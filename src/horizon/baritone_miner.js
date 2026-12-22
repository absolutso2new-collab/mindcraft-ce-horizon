// Baritone-подобный X-Ray сканер, 3D A* планировщик и высокоскоростной майнер руд для Mindcraft-CE (Horizon):
// - X-Ray сканирование загруженных чанков с кластеризацией жил и обходом лавы/воды
// - 3D A* маршрут в памяти до точной дистанции удара (reach <= 2.6 бл.) с обходом лавы и обрывов
// - Raycast-проверка преграды перед блоком и видимая грань (никаких ударов в воздух сквозь стены)
// - Полная зачистка жилы (BFS) и автоматический branch mining на оптимальной высоте Y

import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import { expandFamily, ruLabel, getDropCandidatesForBlock } from './mc_ru_dict.js';
import { SKILL_CODES, makeSkillResult, withTimeout } from './skill_result.js';
import { getEdgeBlacklist, StagnationWatchdog } from './navigation_guard.js';
import { getWorldMemory, SECTOR_VECTORS } from './world_memory.js';
import { getRequiredPickaxeForBlock } from './craft_planner.js';

export function getAdaptivePingMs(bot) {
    const raw = Number(bot?._client?.latency ?? bot?.player?.ping ?? 0);
    return Number.isFinite(raw) ? Math.max(0, Math.min(600, raw)) : 0;
}

const { GoalNear } = pf.goals;

const yieldToEventLoop = () => new Promise(resolve => (typeof setImmediate === 'function' ? setImmediate(resolve) : setTimeout(resolve, 0)));

const BRIDGE_BLOCK_NAMES = ['cobblestone', 'cobbled_deepslate', 'netherrack', 'dirt', 'stone', 'tuff'];

export const TRASH_BLOCKS_PRIORITY = [
    'netherrack', 'cobblestone', 'cobbled_deepslate', 'dirt', 'gravel', 'tuff',
    'andesite', 'diorite', 'granite', 'basalt', 'blackstone',
    'soul_sand', 'soul_soil', 'magma_block', 'sand', 'red_sand', 'flint', 'rotten_flesh',
    'leaf_litter', 'feather', 'wheat_seeds', 'pumpkin_seeds', 'melon_seeds', 'beetroot_seeds',
    'brown_mushroom', 'red_mushroom',
];

const IMPORTANT_ITEM_EXACT = new Set([
    'bow', 'crossbow', 'trident', 'mace', 'shield', 'elytra', 'turtle_helmet',
    'totem_of_undying', 'water_bucket', 'bucket', 'lava_bucket', 'milk_bucket',
    'torch', 'soul_torch', 'lantern', 'crafting_table', 'furnace', 'blast_furnace', 'smoker',
    'diamond', 'emerald', 'netherite_ingot', 'netherite_scrap', 'ancient_debris',
    'iron_ingot', 'raw_iron', 'gold_ingot', 'raw_gold', 'copper_ingot', 'raw_copper',
    'lapis_lazuli', 'redstone', 'coal', 'charcoal', 'stick', 'flint_and_steel',
    'bread', 'apple', 'golden_apple', 'enchanted_golden_apple', 'golden_carrot',
    'cooked_beef', 'cooked_porkchop', 'cooked_chicken', 'cooked_mutton', 'cooked_salmon', 'cooked_cod',
    'ender_pearl', 'blaze_rod', 'saddle', 'name_tag', 'compass', 'clock', 'spyglass',
]);

/** Проверяет, является ли предмет ценным/важным (оружие, инструмент, броня, чары, еда, ценные ресурсы). */
export function isProtectedImportantItem(item) {
    if (!item?.name) return false;
    const name = String(item.name).replace(/^minecraft:/, '');
    if (IMPORTANT_ITEM_EXACT.has(name)) return true;
    if (/_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots|horse_armor)$/.test(name)) return true;
    if (/_(ore|log|stem|planks|bed)$/.test(name)) return true;
    if (name.startsWith('cooked_') || name.endsWith('_potion')) return true;
    if (Array.isArray(item.enchants) && item.enchants.length > 0) return true;
    if (item.nbt?.value?.Enchantments || item.nbt?.value?.StoredEnchantments) return true;
    return false;
}

export const TRASH_DROP_ZONE_RADIUS = 3.2;
export const TRASH_DROP_ZONE_TTL_MS = 20_000;

export function isInsideTrashedDropZone(bot, itemPos, itemName = null, now = Date.now()) {
    const zones = bot?._trashedDropZones;
    if (!Array.isArray(zones) || zones.length === 0 || !itemPos) return false;
    if (itemName && !TRASH_BLOCKS_PRIORITY.includes(itemName)) return false;

    const active = [];
    let matched = false;
    for (const z of zones) {
        if (!z || !z.pos || now >= z.expiresAt) continue;
        active.push(z);
        const r = z.radius ?? TRASH_DROP_ZONE_RADIUS;
        const d = Math.hypot(
            (itemPos.x ?? 0) - (z.pos.x ?? 0),
            (itemPos.y ?? 0) - (z.pos.y ?? 0),
            (itemPos.z ?? 0) - (z.pos.z ?? 0)
        );
        if (d <= r) matched = true;
    }
    if (active.length !== zones.length) {
        bot._trashedDropZones = active;
    }
    return matched;
}

function getEmptySlotsCount(bot) {
    if (typeof bot?.inventory?.emptySlotCount === 'function') {
        return bot.inventory.emptySlotCount();
    }
    const count = bot?.inventory?.items?.()?.length ?? 0;
    return Math.max(0, 36 - count);
}

export const COMPACT_9_TO_1_MAP = {
    coal: 'coal_block',
    raw_iron: 'raw_iron_block',
    iron_ingot: 'iron_block',
    raw_gold: 'raw_gold_block',
    gold_ingot: 'gold_block',
    raw_copper: 'raw_copper_block',
    copper_ingot: 'copper_block',
    diamond: 'diamond_block',
    redstone: 'redstone_block',
    lapis_lazuli: 'lapis_block',
    emerald: 'emerald_block',
};

/**
 * Сжимает попутные ресурсы 9 -> 1 перед выбросом мусора, освобождая слоты без потери ценностей.
 * Не трогает ресурсы, зарезервированные под текущий targetBlockOrFamily в пределах goal.
 */
export async function compactCompressibleResources(bot, targetBlockOrFamily = null, opts = {}) {
    if (!bot?.inventory?.items) return { compacted: 0, craftedBlocks: [] };
    const protectedNames = new Set();
    if (targetBlockOrFamily) {
        protectedNames.add(String(targetBlockOrFamily));
        for (const n of expandFamily(targetBlockOrFamily)) protectedNames.add(n);
        for (const c of getDropCandidatesForBlock(targetBlockOrFamily)) protectedNames.add(c);
    }

    const canCraftApi = typeof opts.craftFn === 'function' || typeof bot.craft === 'function';
    if (!canCraftApi) return { compacted: 0, craftedBlocks: [] };

    const itemsByName = bot.registry?.itemsByName || null;
    const blocksByName = bot.registry?.blocksByName || null;
    let tableBlock = null;
    if (typeof bot.findBlock === 'function') {
        const tableId = blocksByName?.crafting_table?.id;
        tableBlock = tableId != null
            ? bot.findBlock({ matching: tableId, maxDistance: 4.5 })
            : bot.findBlock({ matching: (b) => b?.name === 'crafting_table', maxDistance: 4.5 });
    }

    const items = bot.inventory.items() || [];
    const totals = new Map();
    for (const st of items) {
        if (!st?.name || !COMPACT_9_TO_1_MAP[st.name]) continue;
        totals.set(st.name, (totals.get(st.name) || 0) + (Number(st.count) || 0));
    }

    const candidates = [];
    for (const [srcName, blockName] of Object.entries(COMPACT_9_TO_1_MAP)) {
        if (itemsByName && !itemsByName[blockName]) continue;
        const total = totals.get(srcName) || 0;
        const reserved = protectedNames.has(srcName) ? (opts.reservedGoal ?? Infinity) : 0;
        const available = Math.max(0, total - reserved);
        const canFreeSlot = available >= 18 || (available >= 9 && (available % 64) <= 9);
        if (canFreeSlot) {
            candidates.push({ srcName, blockName, batches: Math.floor(available / 9) });
        }
    }
    if (candidates.length === 0) return { compacted: 0, craftedBlocks: [] };

    let placedTempTable = null;
    if (!tableBlock && typeof opts.craftFn !== 'function' && !opts.noPlaceTable &&
        typeof bot.placeBlock === 'function' && typeof bot.equip === 'function' && bot.entity?.position) {
        const tableItem = items.find(i => i?.name === 'crafting_table');
        if (tableItem && typeof bot.blockAt === 'function') {
            const cur = bot.entity.position.floored();
            for (const [ox, oz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const placePos = cur.offset(ox, 0, oz);
                const floorPos = cur.offset(ox, -1, oz);
                const feetBlk = bot.blockAt(placePos);
                const floorBlk = bot.blockAt(floorPos);
                if (feetBlk && isAirLike(feetBlk) && floorBlk && !isAirLike(floorBlk) && !isFluidBlock(floorBlk)) {
                    try {
                        await bot.equip(tableItem, 'hand');
                        await bot.lookAt?.(floorPos.offset(0.5, 1.0, 0.5), true);
                        await bot.placeBlock(floorBlk, new Vec3(0, 1, 0));
                        const freshTable = bot.blockAt(placePos);
                        if (freshTable?.name === 'crafting_table') {
                            tableBlock = freshTable;
                            placedTempTable = placePos;
                        }
                        break;
                    } catch {
                        // try next spot
                    }
                }
            }
        }
    }

    const craftedBlocks = [];
    let compacted = 0;
    try {
        for (const cand of candidates) {
            if (bot.interrupt_code || cand.batches <= 0) break;
            if (typeof opts.craftFn === 'function') {
                const ok = await opts.craftFn(bot, cand.blockName, cand.batches, cand.srcName, tableBlock);
                if (ok) {
                    compacted += cand.batches;
                    craftedBlocks.push(cand.blockName);
                }
                continue;
            }
            if (!tableBlock && !opts.allowCraftWithoutTable) continue;
            const outId = itemsByName?.[cand.blockName]?.id ?? blocksByName?.[cand.blockName]?.id;
            let recipe = null;
            if (outId != null && typeof bot.recipesFor === 'function') {
                recipe = bot.recipesFor(outId, null, 1, tableBlock || null)?.[0] || null;
            }
            if (!recipe && opts.allowMockCraft) {
                recipe = { result: { id: outId ?? cand.blockName, name: cand.blockName }, outName: cand.blockName };
            }
            if (!recipe) continue;
            try {
                await bot.craft(recipe, cand.batches, tableBlock || null);
                compacted += cand.batches;
                craftedBlocks.push(cand.blockName);
            } catch {
                // ignore individual craft fail
            }
        }
    } finally {
        if (placedTempTable) {
            await safeFastDig(bot, placedTempTable, { equipForBlock: opts.equipForBlock }).catch(() => {});
        }
    }
    return { compacted, craftedBlocks };
}

/**
 * При переполнении инвентаря сначала сжимает попутные ресурсы 9 -> 1, затем сбрасывает мусорные стаки,
 * никогда не трогая целевую руду/блок, инструменты, оружие, броню, еду, зелья и ценности.
 */
export async function ensureInventorySpaceForMining(bot, targetBlockOrFamily = null, opts = {}) {
    if (!bot?.inventory?.items) return { freed: 0, compacted: 0, remainingFreeSlots: 36 };
    const minFreeSlots = opts.minFreeSlots ?? 2;
    const maxStacksToDrop = opts.maxStacksToDrop ?? 3;
    let free = getEmptySlotsCount(bot);
    if (free >= minFreeSlots) {
        return { freed: 0, compacted: 0, remainingFreeSlots: free };
    }

    const compactRes = await compactCompressibleResources(bot, targetBlockOrFamily, opts);
    free = getEmptySlotsCount(bot);
    if (free >= minFreeSlots) {
        return { freed: 0, compacted: compactRes.compacted, remainingFreeSlots: free };
    }

    const protectedNames = new Set();
    if (targetBlockOrFamily) {
        protectedNames.add(String(targetBlockOrFamily));
        for (const n of expandFamily(targetBlockOrFamily)) protectedNames.add(n);
        for (const c of getDropCandidatesForBlock(targetBlockOrFamily)) protectedNames.add(c);
    }

    const items = bot.inventory.items() || [];
    const trash = items
        .filter(i => i && !protectedNames.has(i.name) && !isProtectedImportantItem(i) && TRASH_BLOCKS_PRIORITY.includes(i.name))
        .sort((a, b) => {
            const pa = TRASH_BLOCKS_PRIORITY.indexOf(a.name);
            const pb = TRASH_BLOCKS_PRIORITY.indexOf(b.name);
            return pa - pb || (b.count || 0) - (a.count || 0);
        });

    if (trash.length === 0) {
        return { freed: 0, compacted: compactRes.compacted, remainingFreeSlots: free };
    }

    let freed = 0;
    try {
        await bot.look?.((bot.entity?.yaw || 0) + Math.PI, -0.15, true);
    } catch {
        // ignore look fail
    }

    for (const stack of trash) {
        if (freed >= maxStacksToDrop || free >= minFreeSlots || bot.interrupt_code) break;
        try {
            if (typeof bot.tossStack === 'function') {
                await bot.tossStack(stack);
            } else if (typeof bot.toss === 'function') {
                await bot.toss(stack.type, null, stack.count);
            } else {
                break;
            }
            freed++;
            free = getEmptySlotsCount(bot);
        } catch {
            // try next stack
        }
    }
    if (freed > 0 && bot.entity?.position) {
        const now = Date.now();
        const yaw = bot.entity.yaw || 0;
        const dropPos = new Vec3(
            bot.entity.position.x - Math.sin(yaw) * 1.6,
            bot.entity.position.y,
            bot.entity.position.z - Math.cos(yaw) * 1.6
        );
        if (!Array.isArray(bot._trashedDropZones)) bot._trashedDropZones = [];
        bot._trashedDropZones = bot._trashedDropZones.filter(z => z && now < z.expiresAt);
        bot._trashedDropZones.push({
            pos: dropPos,
            radius: TRASH_DROP_ZONE_RADIUS,
            expiresAt: now + TRASH_DROP_ZONE_TTL_MS,
        });
    }
    return { freed, compacted: compactRes.compacted, remainingFreeSlots: free };
}

/**
 * Выбрасывает ВЕСЬ мусор из инвентаря (только из TRASH_BLOCKS_PRIORITY),
 * строго сохраняя мечи, кирки, топоры, броню, еду, чары и ценные ресурсы.
 */
export async function dropAllTrashFromInventory(bot, opts = {}) {
    if (!bot?.inventory?.items) {
        return { ok: false, freed: 0, count: 0, message: 'Инвентарь недоступен.' };
    }
    const items = bot.inventory.items() || [];
    const trash = items.filter(i => i && !isProtectedImportantItem(i) && TRASH_BLOCKS_PRIORITY.includes(i.name));
    if (trash.length === 0) {
        return { ok: true, freed: 0, count: 0, message: 'Мусора в инвентаре нет — оружие, инструменты и ценности на месте.' };
    }

    try {
        await bot.look?.((bot.entity?.yaw || 0) + Math.PI, -0.15, true);
    } catch {
        // ignore look fail
    }

    let freedStacks = 0;
    let freedItems = 0;
    const droppedNames = new Set();
    for (const stack of trash) {
        if (bot.interrupt_code) break;
        try {
            if (typeof bot.tossStack === 'function') {
                await bot.tossStack(stack);
            } else if (typeof bot.toss === 'function') {
                await bot.toss(stack.type, null, stack.count);
            } else {
                break;
            }
            freedStacks++;
            freedItems += stack.count || 1;
            droppedNames.add(stack.name);
        } catch {
            // ignore single stack error
        }
    }

    if (freedStacks > 0 && bot.entity?.position) {
        const now = Date.now();
        const yaw = bot.entity.yaw || 0;
        const dropPos = new Vec3(
            bot.entity.position.x - Math.sin(yaw) * 1.5,
            bot.entity.position.y,
            bot.entity.position.z - Math.cos(yaw) * 1.5
        );
        if (!Array.isArray(bot._trashedDropZones)) bot._trashedDropZones = [];
        bot._trashedDropZones.push({
            pos: dropPos,
            radius: opts.dropZoneRadius ?? TRASH_DROP_ZONE_RADIUS,
            expiresAt: now + (opts.dropZoneTtlMs ?? TRASH_DROP_ZONE_TTL_MS),
        });
    }

    const labelList = [...droppedNames].slice(0, 6).join(', ');
    return {
        ok: freedStacks > 0,
        freed: freedStacks,
        count: freedItems,
        message: freedStacks > 0
            ? `Выбросил весь мусор (${freedStacks} стак., ${freedItems} шт.: ${labelList}). Мечи, инструменты и ценности сохранены.`
            : 'Не удалось выбросить мусор.',
    };
}

/**
 * Раз в 5 минут (или по вызову) выкапывает небольшую яму на 2 блока в стороне от игрока
 * и сбрасывает туда весь мусор из TRASH_BLOCKS_PRIORITY, не затрагивая важные вещи.
 */
export async function disposeTrashInPit(bot, opts = {}) {
    if (!bot?.inventory?.items || !bot?.entity?.position) {
        return { ok: false, freed: 0, count: 0, pitDug: false, message: 'Бот или инвентарь недоступен.' };
    }
    const items = bot.inventory.items() || [];
    const trash = items.filter(i => i && !isProtectedImportantItem(i) && TRASH_BLOCKS_PRIORITY.includes(i.name));
    if (trash.length === 0) {
        return { ok: true, freed: 0, count: 0, pitDug: false, message: 'Мусора нет.' };
    }

    const pos = bot.entity.position.floored();
    // Выбираем направление В СТОРОНУ ОТ ближайшего игрока, чтобы не кидать мусор ему под ноги
    let awayX = 0;
    let awayZ = 0;
    for (const uname in (bot.players || {})) {
        if (uname === bot.username) continue;
        const pe = bot.players[uname]?.entity;
        if (!pe?.position) continue;
        const d = bot.entity.position.distanceTo(pe.position);
        if (d <= 12) {
            awayX += bot.entity.position.x - pe.position.x;
            awayZ += bot.entity.position.z - pe.position.z;
        }
    }
    const candDirs = [];
    if (Math.hypot(awayX, awayZ) > 0.2) {
        const len = Math.hypot(awayX, awayZ);
        const nx = Math.round((awayX / len) * 2);
        const nz = Math.round((awayZ / len) * 2);
        if (nx !== 0 || nz !== 0) candDirs.push([nx, nz]);
    }
    candDirs.push([2, 0], [-2, 0], [0, 2], [0, -2], [2, 2], [-2, -2], [2, -2], [-2, 2]);

    const softGround = new Set(['dirt', 'grass_block', 'podzol', 'mycelium', 'coarse_dirt', 'rooted_dirt', 'sand', 'red_sand', 'gravel', 'netherrack', 'soul_sand', 'soul_soil', 'stone', 'cobblestone', 'deepslate']);
    const skipDig = new Set(['bedrock', 'chest', 'trapped_chest', 'barrel', 'ender_chest', 'furnace', 'blast_furnace', 'smoker', 'crafting_table', 'bed', 'spawner']);

    let pitCenter = null;
    let pitDug = false;
    if (typeof bot.blockAt === 'function' && typeof bot.dig === 'function') {
        for (const [dx, dz] of candDirs) {
            const top = pos.offset(dx, 0, dz);
            const ground = pos.offset(dx, -1, dz);
            const deeper = pos.offset(dx, -2, dz);
            const bTop = bot.blockAt(top);
            const bGround = bot.blockAt(ground);
            const bDeeper = bot.blockAt(deeper);
            if (!bGround || !bDeeper) continue;
            if (bTop && !isAirLike(bTop) && !['short_grass', 'tall_grass', 'grass', 'fern', 'snow'].includes(bTop.name)) continue;
            if (isFluidBlock(bGround) || isFluidBlock(bDeeper)) continue;
            if (skipDig.has(bGround.name) || skipDig.has(bDeeper.name)) continue;
            if (!softGround.has(bGround.name) && bGround.boundingBox !== 'block') continue;
            pitCenter = ground;
            try {
                await bot.lookAt?.(ground.offset(0.5, 0.5, 0.5), true);
                if (!isAirLike(bGround)) {
                    await bot.dig(bGround).catch(() => {});
                }
                const freshDeeper = bot.blockAt(deeper);
                if (freshDeeper && !isAirLike(freshDeeper) && !isFluidBlock(freshDeeper) && !skipDig.has(freshDeeper.name)) {
                    await bot.dig(freshDeeper).catch(() => {});
                }
                pitDug = true;
            } catch {
                // fallback to tossing away
            }
            break;
        }
    }

    if (pitCenter) {
        try {
            await bot.lookAt?.(pitCenter.offset(0.5, -0.5, 0.5), true);
        } catch {
            // ignore
        }
    } else if (Math.hypot(awayX, awayZ) > 0.2) {
        try {
            await bot.lookAt?.(bot.entity.position.offset(awayX, -0.2, awayZ), true);
        } catch {
            // ignore
        }
    } else {
        try {
            await bot.look?.((bot.entity.yaw || 0) + Math.PI, -0.25, true);
        } catch {
            // ignore
        }
    }

    let freedStacks = 0;
    let freedItems = 0;
    for (const stack of trash) {
        if (bot.interrupt_code) break;
        try {
            if (typeof bot.tossStack === 'function') {
                await bot.tossStack(stack);
            } else if (typeof bot.toss === 'function') {
                await bot.toss(stack.type, null, stack.count);
            } else {
                break;
            }
            freedStacks++;
            freedItems += stack.count || 1;
        } catch {
            // ignore single stack error
        }
    }

    if (freedStacks > 0) {
        const awayLen = Math.hypot(awayX, awayZ);
        const dropPos = pitCenter
            ? pitCenter.offset(0.5, -1, 0.5)
            : bot.entity.position.offset(awayLen > 0.2 ? (awayX / awayLen) * 1.5 : 0, 0, awayLen > 0.2 ? (awayZ / awayLen) * 1.5 : 0);
        if (!Array.isArray(bot._trashedDropZones)) bot._trashedDropZones = [];
        bot._trashedDropZones.push({
            pos: dropPos,
            radius: opts.dropZoneRadius ?? 3.8,
            expiresAt: Date.now() + (opts.dropZoneTtlMs ?? 60_000),
        });
    }

    return {
        ok: freedStacks > 0,
        freed: freedStacks,
        count: freedItems,
        pitDug,
        message: freedStacks > 0
            ? (pitDug
                ? `Выкопал яму и сбросил туда мусор (${freedStacks} стак., ${freedItems} шт.).`
                : `Сбросил мусор в сторону (${freedStacks} стак., ${freedItems} шт.).`)
            : 'Не удалось выбросить мусор.',
    };
}

export const ORE_PROFILES = {
    ancient_debris: { targetY: 15, minY: 8, maxY: 22, dimension: 'nether', maxScanDist: 64, veinRadius: 3 },
    diamond_ore: { targetY: -54, minY: -59, maxY: 16, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    deepslate_diamond_ore: { targetY: -54, minY: -59, maxY: 16, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    redstone_ore: { targetY: -54, minY: -59, maxY: 15, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    deepslate_redstone_ore: { targetY: -54, minY: -59, maxY: 15, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    gold_ore: { targetY: -16, minY: -64, maxY: 32, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    deepslate_gold_ore: { targetY: -16, minY: -64, maxY: 32, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    lapis_ore: { targetY: 0, minY: -32, maxY: 32, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    deepslate_lapis_ore: { targetY: 0, minY: -32, maxY: 32, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    iron_ore: { targetY: 16, minY: -24, maxY: 56, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    deepslate_iron_ore: { targetY: 16, minY: -24, maxY: 56, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    copper_ore: { targetY: 48, minY: 0, maxY: 96, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    deepslate_copper_ore: { targetY: 48, minY: 0, maxY: 96, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    coal_ore: { targetY: 64, minY: 0, maxY: 128, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    deepslate_coal_ore: { targetY: 64, minY: 0, maxY: 128, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 },
    emerald_ore: { targetY: 64, minY: -16, maxY: 256, dimension: 'overworld', maxScanDist: 64, veinRadius: 2 },
    deepslate_emerald_ore: { targetY: 64, minY: -16, maxY: 256, dimension: 'overworld', maxScanDist: 64, veinRadius: 2 },
    nether_quartz_ore: { targetY: 60, minY: 10, maxY: 117, dimension: 'nether', maxScanDist: 64, veinRadius: 3 },
    nether_gold_ore: { targetY: 60, minY: 10, maxY: 117, dimension: 'nether', maxScanDist: 64, veinRadius: 3 },
};

export function getOreProfile(blockOrFamily) {
    const key = String(blockOrFamily || '').replace(/^minecraft:/, '').trim();
    if (!key) return null;
    if (ORE_PROFILES[key]) return { name: key, ...ORE_PROFILES[key] };
    for (const cand of expandFamily(key)) {
        if (ORE_PROFILES[cand]) return { name: cand, ...ORE_PROFILES[cand] };
    }
    if (key.endsWith('_ore')) {
        return { name: key, targetY: 16, minY: -59, maxY: 128, dimension: 'overworld', maxScanDist: 64, veinRadius: 3 };
    }
    return null;
}

export function isBaritoneOreTarget(blockOrFamily) {
    return Boolean(getOreProfile(blockOrFamily));
}

export function checkDimensionForOre(bot, blockOrFamily) {
    const dim = String(bot?.game?.dimension || '').toLowerCase();
    if (!dim) return { ok: true };
    const profile = getOreProfile(blockOrFamily);
    if (!profile) return { ok: true };

    if (profile.dimension === 'nether' && !dim.includes('nether')) {
        const msg = profile.name === 'ancient_debris'
            ? 'Древние обломки встречаются только в Незере (Аду) на высоте Y=14–16. Сейчас я в другом измерении.'
            : `${ruLabel(blockOrFamily)} встречается только в Незере (Аду). Сейчас я в другом измерении.`;
        return { ok: false, message: msg };
    }
    if (profile.dimension === 'overworld' && (dim.includes('nether') || dim.includes('end'))) {
        return {
            ok: false,
            message: `${ruLabel(blockOrFamily)} не встречается в текущем измерении (${dim}).`,
        };
    }
    return { ok: true };
}

function isAirLike(blk) {
    if (!blk?.name) return true;
    return blk.name === 'air' || blk.name === 'cave_air' || blk.name === 'void_air';
}

function isFluidBlock(blk) {
    if (!blk?.name) return false;
    return blk.name === 'water' || blk.name === 'flowing_water' || blk.name === 'bubble_column' ||
        blk.name === 'lava' || blk.name === 'flowing_lava';
}

function isFallingBlock(blk) {
    if (!blk?.name) return false;
    return blk.name === 'gravel' || blk.name === 'sand' || blk.name === 'red_sand' ||
        blk.name === 'suspicious_sand' || blk.name === 'suspicious_gravel' ||
        blk.name === 'anvil' || blk.name === 'chipped_anvil' || blk.name === 'damaged_anvil' ||
        blk.name.endsWith('_concrete_powder');
}

function hasAdjacentFluid(bot, pos) {
    if (typeof bot?.blockAt !== 'function') return false;
    const offsets = [
        [0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    ];
    for (const [dx, dy, dz] of offsets) {
        const b = bot.blockAt(pos.offset(dx, dy, dz));
        if (isFluidBlock(b)) return true;
    }
    return false;
}

function isNetherDim(bot) {
    return String(bot?.game?.dimension || '').toLowerCase().includes('nether');
}

function countBridgeBlocks(bot) {
    let total = 0;
    for (const it of bot?.inventory?.items?.() || []) {
        if (it?.name && BRIDGE_BLOCK_NAMES.includes(it.name)) {
            total += Number(it.count) || 1;
        }
    }
    return total;
}

/**
 * Классифицирует примыкание воды/лавы к блоку руды по 6 граням:
 * - safe (0 жидкостей)
 * - sealable (1-2 боковых/верхних или 1 нижняя жидкость + >=2 строительных блоков + placeBlock)
 * - unsealable (>=3 жидкостей или нет блоков/placeBlock)
 */
export function inspectFluidAdjacency(bot, pos) {
    if (typeof bot?.blockAt !== 'function' || !pos) {
        return { status: 'safe', count: 0, faces: [] };
    }
    const base = pos instanceof Vec3 ? pos.floored() : new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    const offsets = [
        [0, -1, 0], [0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    ];
    const faces = [];
    for (const [dx, dy, dz] of offsets) {
        const nbPos = base.offset(dx, dy, dz);
        const b = bot.blockAt(nbPos);
        if (isFluidBlock(b)) {
            faces.push({ pos: nbPos, dx, dy, dz, isBelow: dy === -1, name: b.name });
        }
    }
    if (faces.length === 0) return { status: 'safe', count: 0, faces };
    const canPlace = typeof bot.placeBlock === 'function' && countBridgeBlocks(bot) >= 2;
    const onlyOneBelowOk = !faces.some(f => f.isBelow) || faces.length <= 2;
    if (canPlace && faces.length <= 2 && onlyOneBelowOk) {
        return { status: 'sealable', count: faces.length, faces };
    }
    return { status: 'unsealable', count: faces.length, faces };
}

/**
 * Аккуратно пломбирует 1-2 примыкающих блока лавы/воды вокруг руды перед её добычей.
 * Для Rust Horizon 26.3 соблюдает reach <= 4.5 и lookAt по опорной грани.
 */
export async function sealFluidAroundOre(bot, orePos) {
    const info = inspectFluidAdjacency(bot, orePos);
    if (info.status === 'safe') return true;
    if (info.status !== 'sealable' || typeof bot?.placeBlock !== 'function') return false;

    const oreVec = orePos instanceof Vec3 ? orePos.floored() : new Vec3(Math.floor(orePos.x), Math.floor(orePos.y), Math.floor(orePos.z));
    const ordered = [...info.faces].sort((a, b) => Number(b.isBelow) - Number(a.isBelow));

    for (const f of ordered) {
        const freshFluid = bot.blockAt?.(f.pos);
        if (!isFluidBlock(freshFluid)) continue;

        const blockItem = (bot.inventory?.items?.() || []).find(i => i?.name && BRIDGE_BLOCK_NAMES.includes(i.name));
        if (!blockItem) return false;

        const eye = bot.entity?.position?.offset(0, 1.62, 0);
        const adjOffsets = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
        const supports = [];
        for (const [ox, oy, oz] of adjOffsets) {
            const refPos = f.pos.offset(ox, oy, oz);
            const isOreSelf = refPos.x === oreVec.x && refPos.y === oreVec.y && refPos.z === oreVec.z;
            const refBlk = bot.blockAt?.(refPos);
            if (!refBlk || isAirLike(refBlk) || isFluidBlock(refBlk)) continue;
            if (!refBlk.position) refBlk.position = refPos;
            if (eye && eye.distanceTo(refPos.offset(0.5, 0.5, 0.5)) > 4.5) continue;
            supports.push({ refPos, refBlk, faceVec: new Vec3(-ox, -oy, -oz), isOreSelf });
        }
        supports.sort((a, b) => Number(a.isOreSelf) - Number(b.isOreSelf));

        let placedOk = false;
        for (const sup of supports) {
            try {
                await bot.equip?.(blockItem, 'hand');
                await bot.lookAt?.(
                    sup.refPos.offset(0.5 + sup.faceVec.x * 0.5, 0.5 + sup.faceVec.y * 0.5, 0.5 + sup.faceVec.z * 0.5),
                    true
                );
                await bot.placeBlock(sup.refBlk, sup.faceVec);
                bot._lastModifiedBlock = { pos: f.pos, action: 'place', at: Date.now() };
                let after = bot.blockAt?.(f.pos);
                const ping = getAdaptivePingMs(bot);
                if (isFluidBlock(after) && ping > 60) {
                    await new Promise(r => setTimeout(r, Math.min(80, ping)));
                    after = bot.blockAt?.(f.pos);
                }
                if (!isFluidBlock(after)) {
                    placedOk = true;
                    break;
                }
            } catch {
                // try next face
            }
        }
        if (!placedOk) return false;
    }

    return !hasAdjacentFluid(bot, oreVec);
}

const PICKAXE_DURABILITY_TIERS = {
    wooden_pickaxe: 1,
    golden_pickaxe: 1,
    stone_pickaxe: 2,
    copper_pickaxe: 2,
    iron_pickaxe: 3,
    diamond_pickaxe: 4,
    netherite_pickaxe: 5,
};

export function getTotalPickaxeDurability(bot, minTier = 1) {
    let total = 0;
    for (const it of bot?.inventory?.items?.() || []) {
        const tier = PICKAXE_DURABILITY_TIERS[it?.name];
        if (!tier || tier < minTier) continue;
        const maxD = it.maxDurability ?? bot?.registry?.itemsByName?.[it.name]?.maxDurability;
        if (maxD == null) return Infinity;
        const used = Number(it.durabilityUsed) || 0;
        total += Math.max(0, Number(maxD) - used);
    }
    return total;
}

export async function ensurePickaxeDurabilityBudget(bot, opts = {}) {
    const minTier = opts.minTier ?? 1;
    const required = opts.minBudget ?? Math.max(140, Math.min(320, (opts.goal || 8) * 6));
    const currentDur = getTotalPickaxeDurability(bot, minTier);
    if (currentDur >= required) return { ok: true, durability: currentDur };

    const itemsByName = bot?.registry?.itemsByName || null;
    const pickSpareName = () => {
        if (minTier >= 4 && (!itemsByName || itemsByName.diamond_pickaxe)) return 'diamond_pickaxe';
        if (minTier >= 3 && (!itemsByName || itemsByName.iron_pickaxe)) return 'iron_pickaxe';
        const inv = bot?.inventory?.items?.() || [];
        const hasIron = inv.some(i => i?.name === 'iron_ingot' && (i.count || 0) >= 3);
        if (hasIron && (!itemsByName || itemsByName.iron_pickaxe)) return 'iron_pickaxe';
        if (minTier <= 2 && itemsByName?.copper_pickaxe && !itemsByName?.stone_pickaxe) return 'copper_pickaxe';
        if (minTier <= 2 && (!itemsByName || itemsByName.stone_pickaxe)) return 'stone_pickaxe';
        return 'iron_pickaxe';
    };

    const spare = pickSpareName();
    if (typeof opts.craftSparePickaxe === 'function') {
        const res = await opts.craftSparePickaxe(bot, spare);
        const afterDur = getTotalPickaxeDurability(bot, minTier);
        return { ok: Boolean(res?.ok || afterDur > currentDur), crafted: spare, durability: afterDur, result: res };
    }
    return { ok: false, needed: spare, durability: currentDur };
}

export function countTargetDropsInInventory(bot, blockOrFamily) {
    if (!bot?.inventory?.items || !blockOrFamily) return 0;
    const names = expandFamily(blockOrFamily);
    const dropCandidates = getDropCandidatesForBlock(blockOrFamily);
    return (bot.inventory.items() || [])
        .filter(it => it?.name && (dropCandidates.includes(it.name) || names.includes(it.name)))
        .reduce((s, it) => s + (Number(it.count) || 0), 0);
}

async function waitForMiningPickupOrDelta(bot, countFn, prevCount, maxWaitMs = 240) {
    if (countFn() > prevCount) return countFn();
    if (typeof bot?.nearestEntity !== 'function') return countFn();
    const hasNearbyDrop = Boolean(bot.nearestEntity(e => e && e.name === 'item' && e.position &&
        bot.entity?.position?.distanceTo(e.position) <= 4.5));
    if (!hasNearbyDrop) return countFn();

    const adaptiveWaitMs = maxWaitMs + Math.min(250, getAdaptivePingMs(bot));
    let collectedEvent = false;
    const onCollect = (collector) => {
        if (!collector || collector.id === bot?.entity?.id) collectedEvent = true;
    };
    bot.on?.('playerCollect', onCollect);
    try {
        const deadline = Date.now() + adaptiveWaitMs;
        while (Date.now() < deadline && !bot.interrupt_code) {
            if (countFn() > prevCount) break;
            if (collectedEvent) {
                await new Promise(r => setTimeout(r, 20));
                break;
            }
            await new Promise(r => setTimeout(r, 45));
        }
    } finally {
        bot.off?.('playerCollect', onCollect);
        bot.removeListener?.('playerCollect', onCollect);
    }
    return countFn();
}

function toolCategoryForBlock(blockName = '') {
    if (blockName.endsWith('_log') || blockName.endsWith('_stem') || blockName.endsWith('_planks') || blockName === 'chest') {
        return 'axe';
    }
    if (blockName.includes('dirt') || blockName.includes('grass_block') || blockName === 'sand' ||
        blockName === 'gravel' || blockName === 'clay' || blockName === 'soul_sand' || blockName === 'soul_soil') {
        return 'shovel';
    }
    return 'pickaxe';
}

function posKey(p) {
    return `${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)}`;
}

function isStandingFloor(bot, pos) {
    const bp = bot?.entity?.position;
    if (!bp || !pos) return false;
    return Math.floor(pos.x) === Math.floor(bp.x) &&
        Math.floor(pos.z) === Math.floor(bp.z) &&
        Math.floor(pos.y) === Math.floor(bp.y) - 1;
}

/**
 * Вектор грани блока, обращённой к глазам бота (исключает удары в верхнюю грань боковых блоков).
 */
export function computeVisibleDigFace(eyePos, blockPos) {
    const dx = eyePos.x - (Math.floor(blockPos.x) + 0.5);
    const dy = eyePos.y - (Math.floor(blockPos.y) + 0.5);
    const dz = eyePos.z - (Math.floor(blockPos.z) + 0.5);
    const ax = Math.abs(dx);
    const ay = Math.abs(dy);
    const az = Math.abs(dz);
    if (ax >= ay && ax >= az) return new Vec3(dx >= 0 ? 1 : -1, 0, 0);
    if (ay >= ax && ay >= az) return new Vec3(0, dy >= 0 ? 1 : -1, 0);
    return new Vec3(0, 0, dz >= 0 ? 1 : -1);
}

function findBlockingBlockOnRay(bot, eyePos, targetCenter, targetPos, ignoreKeys = null) {
    const tx = Math.floor(targetPos.x);
    const ty = Math.floor(targetPos.y);
    const tz = Math.floor(targetPos.z);
    const dist = eyePos.distanceTo(targetCenter);
    if (dist <= 0.8) return null;

    if (typeof bot.world?.raycast === 'function') {
        const dir = targetCenter.clone().subtract(eyePos).normalize();
        const hit = bot.world.raycast(eyePos, dir, dist + 0.4);
        if (hit?.position) {
            const hx = Math.floor(hit.position.x);
            const hy = Math.floor(hit.position.y);
            const hz = Math.floor(hit.position.z);
            const k = `${hx},${hy},${hz}`;
            if ((hx !== tx || hy !== ty || hz !== tz) && !ignoreKeys?.has(k)) {
                const blk = bot.blockAt?.(hit.position);
                if (blk && !isAirLike(blk) && !isFluidBlock(blk) && blk.name !== 'bedrock') {
                    return blk;
                }
            }
        }
        return null;
    }

    if (typeof bot.blockAt !== 'function') return null;
    const ux = (targetCenter.x - eyePos.x) / dist;
    const uy = (targetCenter.y - eyePos.y) / dist;
    const uz = (targetCenter.z - eyePos.z) / dist;
    const botCell = posKey(bot.entity.position);
    const botHeadCell = posKey(bot.entity.position.offset(0, 1, 0));

    for (let d = 0.45; d < dist - 0.45; d += 0.2) {
        const probe = new Vec3(
            Math.floor(eyePos.x + ux * d),
            Math.floor(eyePos.y + uy * d),
            Math.floor(eyePos.z + uz * d)
        );
        const k = posKey(probe);
        if (k === botCell || k === botHeadCell || ignoreKeys?.has(k)) continue;
        if (probe.x === tx && probe.y === ty && probe.z === tz) break;
        const blk = bot.blockAt(probe);
        if (blk && !isAirLike(blk) && !isFluidBlock(blk) && blk.name !== 'bedrock') {
            return blk;
        }
    }
    return null;
}

async function digSingleBlock(bot, blk, opts = {}) {
    if (!blk || isAirLike(blk) || isFluidBlock(blk) || blk.name === 'bedrock') return { ok: false, occluded: false };
    const pos = blk.position;
    if (!pos || isStandingFloor(bot, pos)) return { ok: false, occluded: false };
    const cat = toolCategoryForBlock(blk.name);
    if (opts.equipForBlock && (!opts.toolState || opts.toolState.lastCat !== cat)) {
        await opts.equipForBlock(bot, blk);
        if (opts.toolState) opts.toolState.lastCat = cat;
    }

    const eye = bot.entity.position.offset(0, 1.62, 0);
    const isSmallOrEmptyHitbox = blk.boundingBox !== 'block'
        || blk.name === 'torch' || blk.name === 'wall_torch'
        || blk.name === 'soul_torch' || blk.name === 'soul_wall_torch'
        || blk.name === 'redstone_torch' || blk.name === 'redstone_wall_torch';
    const hasWorldRaycast = !isSmallOrEmptyHitbox && typeof bot.world?.raycast === 'function';
    const faceArg = hasWorldRaycast ? 'raycast' : computeVisibleDigFace(eye, pos);
    const rawDigTime = typeof bot.digTime === 'function' ? Number(bot.digTime(blk)) : 250;
    if (!Number.isFinite(rawDigTime)) return { ok: false, occluded: false };
    const timeoutMs = rawDigTime <= 50 ? 1200 : Math.max(1800, Math.min(20000, Math.ceil(rawDigTime * 1.45) + 1200));

    try {
        if (!hasWorldRaycast) {
            const aimY = (blk.name === 'torch' || blk.name === 'soul_torch' || blk.name === 'redstone_torch') ? 0.25 : 0.5;
            await bot.lookAt?.(pos.offset(0.5, aimY, 0.5), true);
        }
        await withTimeout(
            bot.dig?.(blk, true, faceArg),
            timeoutMs,
            (_, rej) => {
                bot.stopDigging?.();
                rej(new Error('dig_timeout'));
            }
        );
        bot._lastModifiedBlock = { pos, action: 'dig', at: Date.now() };
        return { ok: true, occluded: false };
    } catch (err) {
        const occluded = /not in view|obstructed/i.test(String(err?.message || err));
        return { ok: false, occluded };
    }
}

/**
 * Точная копка без ударов в воздух и без попыток ломать блоки сквозь стены/пол под ногами:
 * - при наличии `world.raycast` сразу бьёт через `bot.dig(blk, true, 'raycast')` (1 точный поворот);
 * - при перекрытии преградой или отсутствии raycast сначала расчищает мешающий блок перед целью.
 */
export async function safeFastDig(bot, posOrBlock, opts = {}) {
    if (!bot?.entity?.position || !posOrBlock) return false;
    const rawPos = posOrBlock.position || posOrBlock;
    const pos = rawPos instanceof Vec3
        ? rawPos.floored()
        : new Vec3(Math.floor(rawPos.x), Math.floor(rawPos.y), Math.floor(rawPos.z));

    if (isStandingFloor(bot, pos)) return false;

    let blk = (typeof bot.blockAt === 'function' ? bot.blockAt(pos) : null) || (posOrBlock.name ? posOrBlock : null);
    if (!blk || isAirLike(blk)) return true;
    if (blk.name === 'bedrock' || isFluidBlock(blk)) return false;
    if (!blk.position) blk = { ...blk, position: pos };

    const targetCenter = pos.offset(0.5, 0.5, 0.5);
    const eye = bot.entity.position.offset(0, 1.62, 0);
    if (eye.distanceTo(targetCenter) > (opts.maxReach ?? 4.6)) return false;

    const clearedBlockers = new Set();
    const clearVisibleBlockers = async (maxClears = 2) => {
        for (let i = 0; i < maxClears; i++) {
            const curEye = bot.entity.position.offset(0, 1.62, 0);
            let blocker = null;
            if (typeof bot.blockAtCursor === 'function') {
                await bot.lookAt?.(targetCenter, true);
                const hit = bot.blockAtCursor(4.8);
                if (hit && hit.position && posKey(hit.position) !== posKey(pos) &&
                    !isAirLike(hit) && !isFluidBlock(hit) && hit.name !== 'bedrock' &&
                    !isStandingFloor(bot, hit.position) &&
                    !clearedBlockers.has(posKey(hit.position))) {
                    blocker = hit;
                }
            }
            if (!blocker) {
                const rayBlocker = findBlockingBlockOnRay(bot, curEye, targetCenter, pos, clearedBlockers);
                if (rayBlocker && rayBlocker.position &&
                    !isStandingFloor(bot, rayBlocker.position) &&
                    !clearedBlockers.has(posKey(rayBlocker.position))) {
                    blocker = rayBlocker;
                }
            }
            if (!blocker || !blocker.position) break;
            if (hasAdjacentFluid(bot, blocker.position)) return false;
            clearedBlockers.add(posKey(blocker.position));
            await digSingleBlock(bot, blocker, opts);
        }
        return true;
    };

    if (typeof bot.world?.raycast === 'function') {
        const firstTry = await digSingleBlock(bot, blk, opts);
        if (firstTry.ok) return true;
        if (!firstTry.occluded) return false;

        const cleared = await clearVisibleBlockers(2);
        if (!cleared) return false;

        blk = (typeof bot.blockAt === 'function' ? bot.blockAt(pos) : null) || blk;
        if (!blk || isAirLike(blk)) return true;
        if (!blk.position) blk = { ...blk, position: pos };
        return (await digSingleBlock(bot, blk, opts)).ok;
    }

    const cleared = await clearVisibleBlockers(2);
    if (!cleared) return false;

    blk = (typeof bot.blockAt === 'function' ? bot.blockAt(pos) : null) || blk;
    if (!blk || isAirLike(blk)) return true;
    if (!blk.position) blk = { ...blk, position: pos };
    return (await digSingleBlock(bot, blk, opts)).ok;
}

/**
 * X-Ray сканирование загруженных чанков с кластеризацией жил и оценкой Baritone-стоимости маршрута.
 */
export function scanOresXRay(bot, blockIds, opts = {}) {
    if (!bot?.entity?.position || typeof bot.findBlocks !== 'function') return [];
    const tScan0 = performance.now();
    const ids = (Array.isArray(blockIds) ? blockIds : [blockIds]).filter(id => id != null);
    if (ids.length === 0) return [];

    const nearDist = opts.nearDist ?? 32;
    const maxDistance = Math.min(opts.maxDistance ?? 64, opts.hardMaxDistance ?? 64);
    const midDist = Math.min(maxDistance, Math.max(nearDist, opts.midDist ?? 48));
    const botPos = bot.entity.position;
    const now = Date.now();
    const dim = String(bot.game?.dimension || 'overworld');
    const idsKey = ids.join(',');
    const cache = bot._horizonXrayCache;

    let raw = null;
    if (!opts.noCache && cache && cache.idsKey === idsKey && cache.dim === dim &&
        cache.maxDistance >= maxDistance && (now - cache.at) < 2500 &&
        Math.hypot(botPos.x - cache.originX, botPos.y - cache.originY, botPos.z - cache.originZ) <= 12) {
        const alive = [];
        for (const p of cache.positions) {
            if (typeof bot.blockAt === 'function') {
                const blk = bot.blockAt(p);
                if (!blk || !ids.includes(blk.type)) continue;
            }
            alive.push(p);
        }
        cache.positions = alive;
        if (alive.length > 0) {
            raw = alive;
        }
    }

    if (!raw) {
        let scannedDist = Math.min(nearDist, maxDistance);
        raw = bot.findBlocks({ matching: ids, maxDistance: scannedDist, count: 96 }) || [];
        if (raw.length < 4 && midDist > nearDist) {
            scannedDist = midDist;
            raw = bot.findBlocks({ matching: ids, maxDistance: scannedDist, count: 112 }) || raw;
        }
        if ((raw.length < 4 || (opts.fullScan && raw.length === 0)) && maxDistance > midDist) {
            scannedDist = maxDistance;
            raw = bot.findBlocks({ matching: ids, maxDistance: scannedDist, count: 128 }) || raw;
        }
        if (raw.length > 0) {
            bot._horizonXrayCache = {
                idsKey,
                dim,
                maxDistance: scannedDist,
                originX: botPos.x,
                originY: botPos.y,
                originZ: botPos.z,
                at: now,
                positions: raw.map(p => (p instanceof Vec3 ? p : new Vec3(p.x, p.y, p.z))),
            };
        }
    }

    const blacklist = opts.blacklist;
    const allowSealable = Boolean(opts.allowSealable);
    let valid = [];
    for (const p of raw) {
        if (!p) continue;
        if (blacklist && blacklist.has(posKey(p))) continue;
        const fluidInfo = inspectFluidAdjacency(bot, p);
        if (fluidInfo.status === 'unsealable') continue;
        if (fluidInfo.status === 'sealable' && !allowSealable) continue;
        const vec = p instanceof Vec3 ? p : new Vec3(p.x, p.y, p.z);
        valid.push({ pos: vec, fluidPenalty: fluidInfo.status === 'sealable' ? 18 : 0 });
    }
    if (valid.length === 0) return [];

    if (valid.length > 64) {
        valid.sort((a, b) => a.pos.distanceTo(botPos) - b.pos.distanceTo(botPos));
        valid = valid.slice(0, 64);
    }

    const buckets = new Map();
    for (const item of valid) {
        const bk = `${Math.floor(item.pos.x / 3)},${Math.floor(item.pos.y / 3)},${Math.floor(item.pos.z / 3)}`;
        let arr = buckets.get(bk);
        if (!arr) {
            arr = [];
            buckets.set(bk, arr);
        }
        arr.push(item.pos);
    }

    const scored = valid.map(({ pos, fluidPenalty }) => {
        let veinSize = 0;
        const bx = Math.floor(pos.x / 3);
        const by = Math.floor(pos.y / 3);
        const bz = Math.floor(pos.z / 3);
        for (let ox = -1; ox <= 1; ox++) {
            for (let oy = -1; oy <= 1; oy++) {
                for (let oz = -1; oz <= 1; oz++) {
                    const arr = buckets.get(`${bx + ox},${by + oy},${bz + oz}`);
                    if (!arr) continue;
                    for (const other of arr) {
                        if (Math.abs(other.x - pos.x) <= 2 && Math.abs(other.y - pos.y) <= 2 && Math.abs(other.z - pos.z) <= 2) {
                            veinSize++;
                        }
                    }
                }
            }
        }
        const horizDist = Math.hypot(pos.x - botPos.x, pos.z - botPos.z);
        const dy = Math.abs(pos.y - botPos.y);
        const dist = Math.hypot(horizDist, dy);
        const cost = horizDist + dy * 1.85 - Math.min(Math.max(0, veinSize - 1), 6) * 1.4 + fluidPenalty;
        return { pos, veinSize: Math.max(1, veinSize), cost, dist, sealable: fluidPenalty > 0 };
    });

    scored.sort((a, b) => a.cost - b.cost || a.dist - b.dist);
    bot?._horizonDecisionLogger?.recordPerfSpan?.('scanOresXRay', performance.now() - tScan0, { found: scored.length });
    return scored;
}

/**
 * Быстрый шаг в соседнюю свободную клетку без 3-секундных зависаний pathfinder.goto.
 */
export async function fastStepIntoCell(bot, targetCell, opts = {}) {
    if (!bot?.entity?.position || !targetCell) return false;
    const pos = bot.entity.position;
    const startX = pos.x;
    const startY = pos.y;
    const startZ = pos.z;
    const cx = Math.floor(targetCell.x) + 0.5;
    const cy = Math.floor(targetCell.y);
    const cz = Math.floor(targetCell.z) + 0.5;

    if (typeof bot.setControlState === 'function') {
        try {
            bot.setControlState('sneak', false);
            try {
                await bot.lookAt?.(new Vec3(cx, cy + 0.5, cz), true);
            } catch {
                // ignore look fail
            }
            const needJump = cy > startY + 0.35;
            bot.setControlState('forward', true);
            if (needJump) bot.setControlState('jump', true);

            const maxMs = opts.maxMs ?? 320;
            const t0 = Date.now();
            while (!bot.interrupt_code && Date.now() - t0 < maxMs) {
                if (needJump && Date.now() - t0 >= 110) {
                    bot.setControlState('jump', false);
                }
                const cur = bot.entity?.position;
                if (!cur) break;
                const hDist = Math.hypot(cur.x - cx, cur.z - cz);
                if (hDist <= 0.62 && Math.abs(cur.y - cy) <= 0.9) {
                    break;
                }
                await new Promise(r => setTimeout(r, 35));
            }
        } finally {
            bot.setControlState('forward', false);
            bot.setControlState('jump', false);
            bot.setControlState('sneak', false);
        }
    }

    const after = bot.entity?.position;
    if (!after) return false;
    const arrivedDirectly = Math.hypot(after.x - cx, after.z - cz) <= 0.78 && Math.abs(after.y - cy) <= 1.1;
    if (arrivedDirectly) return true;

    const fallbackMs = opts.fallbackMs ?? 750;
    if (fallbackMs > 0 && typeof bot.pathfinder?.goto === 'function') {
        try {
            await withTimeout(
                bot.pathfinder.goto(new GoalNear(Math.floor(targetCell.x), cy, Math.floor(targetCell.z), 0.85)),
                fallbackMs,
                () => null
            );
        } catch {
            // ignore fallback failure
        }
        bot.pathfinder?.setGoal?.(null);
    }

    const finalPos = bot.entity.position;
    const moved = Math.hypot(finalPos.x - startX, finalPos.z - startZ) + Math.abs(finalPos.y - startY);
    return moved > 0.25 || (Math.hypot(finalPos.x - cx, finalPos.z - cz) <= 0.95 && Math.abs(finalPos.y - cy) <= 1.2);
}

function buildStepBlocks(cur, next, dy) {
    if (dy <= -2) {
        return [cur.offset(0, 2, 0), next.offset(0, 3, 0), next.offset(0, 2, 0), next.offset(0, 1, 0), next];
    }
    if (dy < 0) {
        return [cur.offset(0, 2, 0), next.offset(0, 2, 0), next.offset(0, 1, 0), next];
    }
    if (dy > 0) {
        return [cur.offset(0, 2, 0), next.offset(0, 1, 0), next];
    }
    return [next.offset(0, 1, 0), next];
}

function orderedCardinalDirs(dx, dz) {
    const primary = Math.abs(dx) >= Math.abs(dz)
        ? [dx >= 0 ? 1 : -1, 0]
        : [0, dz >= 0 ? 1 : -1];
    const [fx, fz] = primary;
    const secondary = Math.abs(dx) >= Math.abs(dz)
        ? [0, dz >= 0 ? 1 : -1]
        : [dx >= 0 ? 1 : -1, 0];
    const [sx, sz] = secondary;
    const all = [[fx, fz], [sx, sz], [-sx, -sz], [-fx, -fz]];
    const seen = new Set();
    return all.filter(([x, z]) => {
        const k = `${x},${z}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

class MinHeap {
    constructor() {
        this.items = [];
    }
    push(node) {
        this.items.push(node);
        let idx = this.items.length - 1;
        while (idx > 0) {
            const p = (idx - 1) >> 1;
            if (this.items[p].f <= this.items[idx].f) break;
            [this.items[p], this.items[idx]] = [this.items[idx], this.items[p]];
            idx = p;
        }
    }
    pop() {
        const top = this.items[0];
        const last = this.items.pop();
        if (this.items.length > 0 && last) {
            this.items[0] = last;
            let idx = 0;
            const n = this.items.length;
            while (true) {
                let best = idx;
                const l = idx * 2 + 1;
                const r = l + 1;
                if (l < n && this.items[l].f < this.items[best].f) best = l;
                if (r < n && this.items[r].f < this.items[best].f) best = r;
                if (best === idx) break;
                [this.items[idx], this.items[best]] = [this.items[best], this.items[idx]];
                idx = best;
            }
        }
        return top;
    }
    get size() {
        return this.items.length;
    }
}

function createCachedBlockReader(bot) {
    const cache = new Map();
    const fluidCache = new Map();
    const getBlock = (pos) => {
        const x = Math.floor(pos.x);
        const y = Math.floor(pos.y);
        const z = Math.floor(pos.z);
        const key = `${x},${y},${z}`;
        if (cache.has(key)) return cache.get(key);
        const blk = bot.blockAt(new Vec3(x, y, z)) ?? null;
        cache.set(key, blk);
        return blk;
    };
    const hasAdjFluid = (pos) => {
        const x = Math.floor(pos.x);
        const y = Math.floor(pos.y);
        const z = Math.floor(pos.z);
        const key = `${x},${y},${z}`;
        if (fluidCache.has(key)) return fluidCache.get(key);
        const offsets = [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]];
        let found = false;
        for (const [dx, dy, dz] of offsets) {
            if (isFluidBlock(getBlock(new Vec3(x + dx, y + dy, z + dz)))) {
                found = true;
                break;
            }
        }
        fluidCache.set(key, found);
        return found;
    };
    return { getBlock, hasAdjFluid };
}

function stepTransitionCost(getBlock, blocks, dy) {
    let cost = 0.9 + (dy <= -2 ? 2.4 : (dy !== 0 ? 0.55 : 0));
    let topY = -Infinity;
    let topPos = null;
    for (const p of blocks) {
        if (p.y > topY) {
            topY = p.y;
            topPos = p;
        }
        const blk = getBlock(p);
        if (!blk || isAirLike(blk)) {
            cost += 0.05;
        } else if (blk.name === 'obsidian' || blk.name === 'crying_obsidian') {
            cost += 35;
        } else if (isFallingBlock(blk)) {
            cost += 14;
        } else if (blk.name === 'netherrack' || blk.name === 'dirt' || blk.name === 'clay' || blk.name === 'soul_sand' || blk.name === 'soul_soil') {
            cost += 0.35;
        } else {
            cost += 1.1;
        }
    }
    if (topPos) {
        const above = getBlock(topPos.offset(0, 1, 0));
        if (isFallingBlock(above)) {
            cost += 14;
        }
    }
    return cost;
}

function initBaritoneSearch(bot, startCell, targetPos, opts = {}) {
    if (!bot || typeof bot.blockAt !== 'function' || !startCell || !targetPos) return null;
    const reach = opts.reach ?? 2.15;
    const maxExpansions = opts.maxExpansions ?? 2200;
    const allowPartial = opts.allowPartial !== false;
    const { getBlock, hasAdjFluid } = createCachedBlockReader(bot);

    const start = new Vec3(Math.floor(startCell.x), Math.floor(startCell.y), Math.floor(startCell.z));
    const tx = Math.floor(targetPos.x) + 0.5;
    const ty = Math.floor(targetPos.y) + 0.5;
    const tz = Math.floor(targetPos.z) + 0.5;
    const targetCenter = new Vec3(tx, ty, tz);
    const targetFloor = new Vec3(Math.floor(targetPos.x), Math.floor(targetPos.y), Math.floor(targetPos.z));

    const isReachable = (p) => Math.hypot(p.x + 0.5 - tx, p.y + 1.62 - ty, p.z + 0.5 - tz) <= reach;
    const hasClearSight = (p) => !findBlockingBlockOnRay({ blockAt: getBlock, entity: bot.entity, world: bot.world }, p.offset(0.5, 1.62, 0.5), targetCenter, targetFloor);
    if (isReachable(start) && (opts.skipRayCheck || hasClearSight(start))) {
        return { immediate: [] };
    }

    const h = (p) => Math.hypot(p.x - targetFloor.x, p.z - targetFloor.z) + Math.abs(p.y - targetFloor.y) * 1.45;
    const startKey = posKey(start);
    const startDist = h(start);
    const open = new MinHeap();
    open.push({ pos: start, key: startKey, g: 0, f: startDist });

    const blacklist = opts.edgeBlacklist || getEdgeBlacklist(bot);
    return {
        immediate: null,
        maxExpansions,
        allowPartial,
        skipRayCheck: Boolean(opts.skipRayCheck),
        blacklist,
        now: Date.now(),
        getBlock,
        hasAdjFluid,
        isReachable,
        hasClearSight,
        h,
        startKey,
        startDist,
        open,
        gScore: new Map([[startKey, 0]]),
        parent: new Map(),
        closed: new Set(),
        dirs: [[1, 0], [-1, 0], [0, 1], [0, -1]],
        dys: [0, -1, 1, -2],
        fallbackGoalKey: null,
        bestProgressKey: null,
        bestProgressDist: startDist,
        expansions: 0,
    };
}

function reconstructBaritonePath(parent, endKey) {
    const path = [];
    let k = endKey;
    while (parent.has(k)) {
        const rec = parent.get(k);
        path.push({ pos: rec.pos, blocks: rec.blocks, dy: rec.dy });
        k = rec.prevKey;
    }
    path.reverse();
    return path;
}

function stepBaritoneSearch(ctx) {
    const curNode = ctx.open.pop();
    if (!curNode) return { done: true, result: null };
    if (ctx.closed.has(curNode.key)) return { done: false };
    ctx.closed.add(curNode.key);
    ctx.expansions++;

    if (ctx.isReachable(curNode.pos)) {
        if (ctx.skipRayCheck || ctx.hasClearSight(curNode.pos)) {
            return { done: true, result: reconstructBaritonePath(ctx.parent, curNode.key) };
        }
        if (!ctx.fallbackGoalKey) ctx.fallbackGoalKey = curNode.key;
    }

    if (curNode.key !== ctx.startKey) {
        const curDist = ctx.h(curNode.pos);
        if (curDist < ctx.bestProgressDist) {
            ctx.bestProgressDist = curDist;
            ctx.bestProgressKey = curNode.key;
        }
    }

    const cur = curNode.pos;
    for (const [fx, fz] of ctx.dirs) {
        for (const dy of ctx.dys) {
            const next = cur.offset(fx, dy, fz);
            if (next.y < -62 || next.y > 318) continue;
            const nk = posKey(next);
            if (ctx.closed.has(nk)) continue;

            const floor = ctx.getBlock(next.offset(0, -1, 0));
            if (!floor || isAirLike(floor) || isFluidBlock(floor)) continue;

            if (dy <= -2) {
                const upperStepFloor = ctx.getBlock(cur.offset(fx, -2, fz));
                if (upperStepFloor && (!isAirLike(upperStepFloor) || isFluidBlock(upperStepFloor))) continue;
            }

            const blocks = buildStepBlocks(cur, next, dy);
            let safe = true;
            for (const bp of blocks) {
                const blk = ctx.getBlock(bp);
                if (!blk || blk.name === 'bedrock' || isFluidBlock(blk) || ctx.hasAdjFluid(bp)) {
                    safe = false;
                    break;
                }
            }
            if (!safe) continue;

            const edgePenalty = ctx.blacklist ? ctx.blacklist.getStepPenalty(cur, next, ctx.now) : 0;
            if (edgePenalty >= 100) continue;

            const ng = curNode.g + stepTransitionCost(ctx.getBlock, blocks, dy) + edgePenalty * 0.25;
            if (ng < (ctx.gScore.get(nk) ?? Infinity)) {
                ctx.gScore.set(nk, ng);
                ctx.parent.set(nk, { prevKey: curNode.key, pos: next, blocks, dy });
                ctx.open.push({ pos: next, key: nk, g: ng, f: ng + ctx.h(next) });
            }
        }
    }
    return { done: false };
}

function finalizeBaritoneSearch(ctx) {
    if (ctx.fallbackGoalKey) return reconstructBaritonePath(ctx.parent, ctx.fallbackGoalKey);
    if (ctx.allowPartial && ctx.bestProgressKey && ctx.bestProgressDist <= ctx.startDist - 1.8) {
        return reconstructBaritonePath(ctx.parent, ctx.bestProgressKey);
    }
    return null;
}

/**
 * 3D A* планировщик в памяти по bot.blockAt:
 * находит безопасный маршрут вокруг лавы и обрывов до точной дистанции удара (`reach <= 2.6`).
 */
export function computeBaritonePath3D(bot, startCell, targetPos, opts = {}) {
    const t0 = performance.now();
    const ctx = initBaritoneSearch(bot, startCell, targetPos, opts);
    if (!ctx) return null;
    if (ctx.immediate) return ctx.immediate;

    let res = null;
    while (ctx.open.size > 0 && ctx.expansions < ctx.maxExpansions) {
        const step = stepBaritoneSearch(ctx);
        if (step.done) {
            res = step.result;
            break;
        }
    }
    if (!res) res = finalizeBaritoneSearch(ctx);
    bot?._horizonDecisionLogger?.recordPerfSpan?.('computeBaritonePath3D', performance.now() - t0, { expansions: ctx.expansions });
    return res;
}

/**
 * Неблокирующий асинхронный 3D A* планировщик: отдаёт управление event loop каждые ~10мс / 100 узлов,
 * чтобы не срывать KeepAlive-пакеты при поиске длинных подземных маршрутов.
 */
export async function computeBaritonePath3DAsync(bot, startCell, targetPos, opts = {}) {
    const ctx = initBaritoneSearch(bot, startCell, targetPos, opts);
    if (!ctx) return null;
    if (ctx.immediate) return ctx.immediate;

    const timeBudgetMs = opts.timeBudgetMs ?? 140;
    let cpuMs = 0;
    let sliceStart = Date.now();
    let sinceYield = 0;

    while (ctx.open.size > 0 && ctx.expansions < ctx.maxExpansions && !bot.interrupt_code) {
        const step = stepBaritoneSearch(ctx);
        if (step.done) return step.result;
        sinceYield++;
        const now = Date.now();
        if (sinceYield >= 100 || now - sliceStart >= 10) {
            cpuMs += now - sliceStart;
            if (cpuMs >= timeBudgetMs) break;
            await yieldToEventLoop();
            sliceStart = Date.now();
            sinceYield = 0;
        }
    }
    return finalizeBaritoneSearch(ctx);
}

function chooseSafeTunnelStep(bot, cur, targetPos, visitedSet = null) {
    const dx = targetPos.x - cur.x;
    const dz = targetPos.z - cur.z;
    const dirs = orderedCardinalDirs(dx, dz);
    const wantDy = targetPos.y < cur.y - 1 ? -1 : (targetPos.y > cur.y + 1 ? 1 : 0);
    const dyAttempts = wantDy !== 0 ? [wantDy, 0] : [0];

    for (const passVisited of [false, true]) {
        for (const dy of dyAttempts) {
            for (const [fx, fz] of dirs) {
                const next = cur.offset(fx, dy, fz);
                if (!passVisited && visitedSet?.has(posKey(next))) continue;
                const blocks = buildStepBlocks(cur, next, dy);
                let safe = true;
                for (const p of blocks) {
                    const blk = bot.blockAt?.(p);
                    if (blk && (blk.name === 'bedrock' || isFluidBlock(blk))) {
                        safe = false;
                        break;
                    }
                    if (hasAdjacentFluid(bot, p)) {
                        safe = false;
                        break;
                    }
                }
                if (!safe) continue;

                const floor = bot.blockAt?.(next.offset(0, -1, 0));
                if (!floor || isAirLike(floor) || isFluidBlock(floor)) continue;

                return { next, blocks, dir: [fx, fz], dy };
            }
        }
    }
    return null;
}

async function tryBridgeOneBlock(bot, cur, targetPos, visitedSet = null) {
    if (typeof bot?.placeBlock !== 'function' || typeof bot?.equip !== 'function') return null;
    const invItems = bot.inventory?.items?.() || [];
    const bridgeItem = BRIDGE_BLOCK_NAMES.map(name => invItems.find(i => i?.name === name)).find(Boolean);
    if (!bridgeItem) return null;

    const refPos = cur.offset(0, -1, 0);
    const refBlk = bot.blockAt?.(refPos);
    if (!refBlk || isAirLike(refBlk) || isFluidBlock(refBlk)) return null;

    const dirs = orderedCardinalDirs(targetPos.x - cur.x, targetPos.z - cur.z);
    for (const [fx, fz] of dirs) {
        const next = cur.offset(fx, 0, fz);
        if (visitedSet?.has(posKey(next))) continue;
        const floorPos = next.offset(0, -1, 0);
        const floor = bot.blockAt?.(floorPos);
        if (!floor || !isAirLike(floor) || isFluidBlock(floor) || hasAdjacentFluid(bot, floorPos)) continue;
        const blocks = buildStepBlocks(cur, next, 0);
        const unsafe = blocks.some(p => {
            const b = bot.blockAt?.(p);
            return (b && (b.name === 'bedrock' || isFluidBlock(b))) || hasAdjacentFluid(bot, p);
        });
        if (unsafe) continue;

        try {
            bot._horizonAllowSneak = true;
            bot.setControlState?.('sneak', true);
            await bot.equip(bridgeItem, 'hand');
            await bot.placeBlock(refBlk, new Vec3(fx, 0, fz));
            const placed = bot.blockAt?.(floorPos);
            if (placed && !isAirLike(placed) && !isFluidBlock(placed)) {
                return { next, blocks, dir: [fx, fz], dy: 0 };
            }
        } catch {
            // try next direction
        } finally {
            bot.setControlState?.('sneak', false);
            bot._horizonAllowSneak = false;
        }
    }
    return null;
}

async function maybePlaceMiningTorch(bot, state) {
    if (!bot?.entity?.position || bot.entity.position.y >= 55) return false;
    if (!state || state.stepsSinceTorch < 12) return false;
    if (typeof bot.placeBlock !== 'function' || typeof bot.equip !== 'function') return false;
    const torch = (bot.inventory?.items?.() || []).find(i => i?.name === 'torch');
    if (!torch) return false;

    const cur = new Vec3(
        Math.floor(bot.entity.position.x),
        Math.floor(bot.entity.position.y),
        Math.floor(bot.entity.position.z)
    );
    const feet = bot.blockAt?.(cur);
    const floor = bot.blockAt?.(cur.offset(0, -1, 0));
    if (!isAirLike(feet) || !floor || isAirLike(floor) || isFluidBlock(floor) || isFallingBlock(floor)) {
        return false;
    }
    try {
        await bot.equip(torch, 'hand');
        await bot.placeBlock(floor, new Vec3(0, 1, 0));
        state.stepsSinceTorch = 0;
        return true;
    } catch {
        return false;
    }
}

async function plugAdjacentFluid(bot, cur, targetPos) {
    if (typeof bot?.placeBlock !== 'function' || typeof bot?.equip !== 'function') return false;
    const invItems = bot.inventory?.items?.() || [];
    const blockItem = BRIDGE_BLOCK_NAMES.map(name => invItems.find(i => i?.name === name)).find(Boolean);
    if (!blockItem) return false;

    const eye = bot.entity?.position?.offset(0, 1.62, 0);
    const dirs = [...orderedCardinalDirs((targetPos?.x ?? cur.x) - cur.x, (targetPos?.z ?? cur.z) - cur.z), [0, 0]];
    for (const [fx, fz] of dirs) {
        const dys = (fx === 0 && fz === 0) ? [1, -1] : [0, 1, -1];
        for (const dy of dys) {
            const fluidPos = cur.offset(fx, dy, fz);
            const fluidBlk = bot.blockAt?.(fluidPos);
            if (!isFluidBlock(fluidBlk)) continue;
            const adjOffsets = [[0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0]];
            for (const [ox, oy, oz] of adjOffsets) {
                const refPos = fluidPos.offset(ox, oy, oz);
                const refBlk = bot.blockAt?.(refPos);
                if (refBlk && !isAirLike(refBlk) && !isFluidBlock(refBlk)) {
                    if (!refBlk.position) refBlk.position = refPos;
                    if (eye && eye.distanceTo(refPos.offset(0.5, 0.5, 0.5)) > 4.5) continue;
                    try {
                        await bot.equip(blockItem, 'hand');
                        const faceVec = new Vec3(-ox, -oy, -oz);
                        await bot.lookAt?.(refPos.offset(0.5 + faceVec.x * 0.5, 0.5 + faceVec.y * 0.5, 0.5 + faceVec.z * 0.5), true);
                        await bot.placeBlock(refBlk, faceVec);
                        bot._lastModifiedBlock = { pos: fluidPos, action: 'place', at: Date.now() };
                        if (!isFluidBlock(bot.blockAt?.(fluidPos))) return true;
                    } catch {
                        // try another support face
                    }
                }
            }
        }
    }
    return false;
}

function hasExposedNetherLava(bot, aroundPos) {
    if (!isNetherDim(bot) || typeof bot?.blockAt !== 'function' || !aroundPos) return false;
    const base = aroundPos instanceof Vec3 ? aroundPos.floored() : new Vec3(Math.floor(aroundPos.x), Math.floor(aroundPos.y), Math.floor(aroundPos.z));
    for (const [dx, dy, dz] of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]) {
        const b = bot.blockAt(base.offset(dx, dy, dz));
        if (b && (b.name === 'lava' || b.name === 'flowing_lava')) return base.offset(dx, dy, dz);
    }
    return null;
}

/**
 * Быстрый направленный 3D-прокоп 1x2 к целевому блоку через 3D A* (с обходом лавы/обрывов и защитой от топтания).
 */
export async function tunnelDirectToTarget(bot, targetPos, opts = {}) {
    if (!bot?.entity?.position || !targetPos) return { ok: false, steps: 0 };
    const reach = opts.reach ?? 2.15;
    const maxSteps = opts.maxSteps ?? 48;
    const targetCenter = new Vec3(Math.floor(targetPos.x) + 0.5, Math.floor(targetPos.y) + 0.5, Math.floor(targetPos.z) + 0.5);

    const toolState = { lastCat: null };
    const torchState = { stepsSinceTorch: 0 };
    const visited = new Set([posKey(bot.entity.position)]);
    const edgeBlacklist = opts.edgeBlacklist || getEdgeBlacklist(bot);
    const watchdog = opts.watchdog || new StagnationWatchdog();
    const hardDeadline = Date.now() + (opts.maxDurationMs ?? 45_000);
    let stepsDone = 0;
    let stalled = 0;

    try {
        while (stepsDone < maxSteps && !bot.interrupt_code) {
            if (Date.now() >= hardDeadline) {
                return makeSkillResult({
                    ok: false,
                    code: SKILL_CODES.TIMEOUT,
                    reason: 'timeout',
                    steps: stepsDone,
                    messageRu: 'Превышен лимит времени прокопа тоннеля.',
                });
            }
        await yieldToEventLoop();
        if (!bot?.entity?.position) break;
        const moveStag = watchdog.observeMove(bot.entity.position, targetPos, { bot });
        if (moveStag.stagnant) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.STAGNATION,
                reason: 'stagnation',
                detail: moveStag,
                steps: stepsDone,
                messageRu: 'Движение зациклилось при прокопе — меняю направление.',
            });
        }
        const eyePos = bot.entity.position.offset(0, 1.62, 0);
        if (eyePos.distanceTo(targetCenter) <= reach) {
            return { ok: true, reached: true, steps: stepsDone };
        }
        if (opts.targetBlock && stepsDone > 0 && stepsDone % 8 === 0) {
            await ensureInventorySpaceForMining(bot, opts.targetBlock, { minFreeSlots: 2 });
        }

        // Если в голове у бота осыпался гравий/песок — мгновенно расчищаем на месте!
        const headCell = new Vec3(
            Math.floor(bot.entity.position.x),
            Math.floor(bot.entity.position.y) + 1,
            Math.floor(bot.entity.position.z)
        );
        const headBlk = bot.blockAt?.(headCell);
        if (isFallingBlock(headBlk)) {
            await safeFastDig(bot, headCell, { equipForBlock: opts.equipForBlock, toolState });
        }

        const cur = new Vec3(
            Math.floor(bot.entity.position.x),
            Math.floor(bot.entity.position.y),
            Math.floor(bot.entity.position.z)
        );

        const path = await computeBaritonePath3DAsync(bot, cur, targetPos, {
            reach,
            maxExpansions: opts.maxExpansions ?? 1800,
            allowPartial: true,
        });

        if (path && path.length > 0) {
            let needReplan = false;
            for (let i = 0; i < path.length && stepsDone < maxSteps && !bot.interrupt_code; i++) {
                if (!bot?.entity?.position) break;
                const step = path[i];
                const curEye = bot.entity.position.offset(0, 1.62, 0);
                if (curEye.distanceTo(targetCenter) <= reach) {
                    return { ok: true, reached: true, steps: stepsDone };
                }
                if (opts.blockIds?.length && stepsDone > 0 && stepsDone % 3 === 0 && typeof bot.findBlocks === 'function') {
                    const closeOre = bot.findBlocks({ matching: opts.blockIds, maxDistance: 2.5, count: 1 })
                        .filter(p => !hasAdjacentFluid(bot, p));
                    if (closeOre.length > 0) {
                        return { ok: true, reached: true, spottedPos: closeOre[0], steps: stepsDone };
                    }
                }

                // Непрерывное ускоренное копание (Hold-LMB look-ahead до 3 горизонтальных шагов на прямой без гравия)
                const curCell = new Vec3(
                    Math.floor(bot.entity.position.x),
                    Math.floor(bot.entity.position.y),
                    Math.floor(bot.entity.position.z)
                );
                const dx0 = step.pos.x - curCell.x;
                const dz0 = step.pos.z - curCell.z;
                const isSafeStepBlocks = (blocks) => !blocks.some(bp => {
                    const b = bot.blockAt?.(bp);
                    return (b && (b.name === 'bedrock' || isFluidBlock(b) || isFallingBlock(b))) ||
                        hasAdjacentFluid(bot, bp) ||
                        isFallingBlock(bot.blockAt?.(bp.offset(0, 1, 0)));
                });

                if (step.dy === 0 && Math.abs(dx0) + Math.abs(dz0) === 1 && isSafeStepBlocks(step.blocks)) {
                    const segSteps = [step];
                    while (segSteps.length < 2 && i + segSteps.length < path.length && stepsDone + segSteps.length < maxSteps) {
                        const prev = segSteps[segSteps.length - 1];
                        const nxt = path[i + segSteps.length];
                        if (nxt.dy !== 0 || nxt.pos.x - prev.pos.x !== dx0 || nxt.pos.z - prev.pos.z !== dz0) break;
                        if (!isSafeStepBlocks(nxt.blocks)) break;
                        const allWithinReach = nxt.blocks.every(bp => curEye.distanceTo(bp.offset(0.5, 0.5, 0.5)) <= 3.8);
                        if (!allWithinReach) break;
                        segSteps.push(nxt);
                    }
                    if (segSteps.length >= 2) {
                        // Копаем строго поклетково (step1.head -> step1.feet -> step2.head -> step2.feet)
                        const clearedSteps = [];
                        for (const s of segSteps) {
                            let stepCleared = true;
                            for (const bp of s.blocks) {
                                const dug = await safeFastDig(bot, bp, { equipForBlock: opts.equipForBlock, toolState });
                                if (dug && hasExposedNetherLava(bot, bp)) {
                                    const plugged = await plugAdjacentFluid(bot, bp, targetPos);
                                    if (!plugged) {
                                        const backCell = curCell.offset(-Math.sign(dx0), 0, -Math.sign(dz0));
                                        const backFloor = bot.blockAt?.(backCell.offset(0, -1, 0));
                                        if (backFloor && !isAirLike(backFloor) && !isFluidBlock(backFloor)) {
                                            await fastStepIntoCell(bot, backCell, { maxMs: 180, fallbackMs: 0 });
                                        }
                                        edgeBlacklist.recordFailure(curCell, s.pos, 'nether_fast_lava');
                                        return makeSkillResult({
                                            ok: false,
                                            code: SKILL_CODES.FLUID_HAZARD,
                                            reason: 'nether_fast_lava',
                                            steps: stepsDone,
                                            messageRu: 'Вскрыл лаву в Незере и откатился назад.',
                                        });
                                    }
                                    stepCleared = false;
                                    break;
                                }
                                if (!dug) {
                                    stepCleared = false;
                                    break;
                                }
                            }
                            if (!stepCleared) break;
                            clearedSteps.push(s);
                        }
                        if (clearedSteps.length === 0) {
                            needReplan = true;
                            break;
                        }
                        const endCell = clearedSteps[clearedSteps.length - 1].pos;
                        if (typeof bot.setControlState === 'function') {
                            const ex = Math.floor(endCell.x) + 0.5;
                            const ez = Math.floor(endCell.z) + 0.5;
                            bot.setControlState('sneak', false);
                            try { await bot.lookAt?.(new Vec3(ex, endCell.y + 0.5, ez), true); } catch { /* ignore */ }
                            bot.setControlState('forward', true);
                            const t0 = Date.now();
                            const maxSegMs = clearedSteps.length * 270;
                            while (!bot.interrupt_code && Date.now() - t0 < maxSegMs) {
                                const cpos = bot.entity.position;
                                if (Math.hypot(cpos.x - ex, cpos.z - ez) <= 0.65) break;
                                await new Promise(r => setTimeout(r, 35));
                            }
                            bot.setControlState('forward', false);
                        }
                        for (const s of clearedSteps) {
                            const sx = Math.floor(s.pos.x) + 0.5;
                            const sz = Math.floor(s.pos.z) + 0.5;
                            const curDistS = Math.hypot(bot.entity.position.x - sx, bot.entity.position.z - sz);
                            if (curDistS > 0.85 && (Math.abs(bot.entity.position.x - sx) > 0.85 || Math.abs(bot.entity.position.z - sz) > 0.85)) {
                                // Если бот уже перешагнул эту клетку вперёд по направлению (dx0, dz0), не откатываемся назад!
                                const proj = (bot.entity.position.x - sx) * dx0 + (bot.entity.position.z - sz) * dz0;
                                if (proj < -0.5) {
                                    await fastStepIntoCell(bot, s.pos, { maxMs: 280, fallbackMs: opts.fallbackMs ?? 600 });
                                }
                            }
                            visited.add(posKey(s.pos));
                        }
                        stepsDone += clearedSteps.length;
                        torchState.stepsSinceTorch += clearedSteps.length;
                        if (torchState.stepsSinceTorch >= 12) {
                            await maybePlaceMiningTorch(bot, torchState);
                        }
                        i += clearedSteps.length - 1;
                        stalled = 0;
                        if (clearedSteps.length < segSteps.length) {
                            needReplan = true;
                            break;
                        }
                        continue;
                    }
                }

                // Перепроверка безопасности прямо перед выкапыванием (лава могла потечь)
                const unsafeNow = step.blocks.some(bp => {
                    const b = bot.blockAt?.(bp);
                    return (b && (b.name === 'bedrock' || isFluidBlock(b))) || hasAdjacentFluid(bot, bp);
                });
                if (unsafeNow) {
                    needReplan = true;
                    break;
                }

                // Копаем строго в геометрическом порядке buildStepBlocks (сверху вниз, открывая видимость следующего блока)
                let netherLavaAborted = false;
                for (const bp of step.blocks) {
                    const dugOk = await safeFastDig(bot, bp, { equipForBlock: opts.equipForBlock, toolState });
                    if (dugOk && hasExposedNetherLava(bot, bp)) {
                        const plugged = await plugAdjacentFluid(bot, bp, targetPos);
                        if (!plugged) {
                            const backCell = curCell.offset(-Math.sign(dx0), 0, -Math.sign(dz0));
                            const backFloor = bot.blockAt?.(backCell.offset(0, -1, 0));
                            if (backFloor && !isAirLike(backFloor) && !isFluidBlock(backFloor)) {
                                await fastStepIntoCell(bot, backCell, { maxMs: 180, fallbackMs: 0 });
                            }
                            edgeBlacklist.recordFailure(curCell, step.pos, 'nether_fast_lava');
                            return makeSkillResult({
                                ok: false,
                                code: SKILL_CODES.FLUID_HAZARD,
                                reason: 'nether_fast_lava',
                                steps: stepsDone,
                                messageRu: 'Вскрыл лаву в Незере и откатился назад.',
                            });
                        }
                        netherLavaAborted = true;
                        break;
                    }
                }
                if (netherLavaAborted) {
                    needReplan = true;
                    break;
                }

                // Сливаем и выкапываем осыпающийся гравий/песок только если он есть
                const hasPotentialFalling = step.blocks.some(bp =>
                    isFallingBlock(bot.blockAt?.(bp)) || isFallingBlock(bot.blockAt?.(bp.offset(0, 1, 0)))
                ) || isFallingBlock(bot.blockAt?.(step.pos.offset(0, 2, 0)));
                if (hasPotentialFalling) {
                    for (let g = 0; g < 6 && !bot.interrupt_code; g++) {
                        const fBlk = bot.blockAt?.(step.pos);
                        const hBlk = bot.blockAt?.(step.pos.offset(0, 1, 0));
                        const aboveBlk = bot.blockAt?.(step.pos.offset(0, 2, 0));
                        if (isFallingBlock(hBlk)) {
                            await safeFastDig(bot, step.pos.offset(0, 1, 0), { equipForBlock: opts.equipForBlock, toolState });
                            continue;
                        }
                        if (isFallingBlock(fBlk)) {
                            await safeFastDig(bot, step.pos, { equipForBlock: opts.equipForBlock, toolState });
                            continue;
                        }
                        if (isFallingBlock(aboveBlk) && isAirLike(hBlk)) {
                            await new Promise(r => setTimeout(r, 140));
                            continue;
                        }
                        break;
                    }
                }

                const stepped = await fastStepIntoCell(bot, step.pos, { maxMs: 300, fallbackMs: opts.fallbackMs ?? 700 });
                stepsDone++;
                torchState.stepsSinceTorch++;
                if (torchState.stepsSinceTorch >= 12) {
                    await maybePlaceMiningTorch(bot, torchState);
                }
                visited.add(posKey(bot.entity.position));
                if (!stepped) {
                    edgeBlacklist.recordFailure(curCell, step.pos, 'step_failed');
                    stalled++;
                    if (stalled >= 3) {
                        return makeSkillResult({
                            ok: false,
                            code: SKILL_CODES.NO_PATH,
                            reason: 'stalled',
                            steps: stepsDone,
                            messageRu: 'Не удалось пройти вперёд по туннелю.',
                        });
                    }
                    needReplan = true;
                    break;
                }
                stalled = 0;
            }
            if (needReplan) continue;
            continue;
        }

        // Fallback: если A* вернул null (напр. дальняя цель за пределами 1800 узлов или обрыв), делаем безопасный шаг без осцилляций
        let fallbackStep = chooseSafeTunnelStep(bot, cur, targetPos, visited);
        if (!fallbackStep) {
            fallbackStep = await tryBridgeOneBlock(bot, cur, targetPos, visited);
        }
        if (!fallbackStep && await plugAdjacentFluid(bot, cur, targetPos)) {
            fallbackStep = chooseSafeTunnelStep(bot, cur, targetPos, visited);
        }
        if (!fallbackStep) {
            return { ok: false, reason: 'blocked', steps: stepsDone };
        }
        for (const bp of fallbackStep.blocks) {
            await safeFastDig(bot, bp, { equipForBlock: opts.equipForBlock, toolState });
        }
        const stepped = await fastStepIntoCell(bot, fallbackStep.next, { maxMs: 320, fallbackMs: opts.fallbackMs ?? 750 });
        stepsDone++;
        torchState.stepsSinceTorch++;
        if (torchState.stepsSinceTorch >= 12) {
            await maybePlaceMiningTorch(bot, torchState);
        }
        visited.add(posKey(bot.entity.position));
        if (!stepped) {
            edgeBlacklist.recordFailure(cur, fallbackStep.next, 'fallback_step_failed');
            stalled++;
            if (stalled >= 3) {
                return makeSkillResult({
                    ok: false,
                    code: SKILL_CODES.NO_PATH,
                    reason: 'stalled',
                    steps: stepsDone,
                    messageRu: 'Путь в туннеле заблокирован.',
                });
            }
        } else {
            stalled = 0;
        }
    }

    const finalEye = bot.entity?.position?.offset(0, 1.62, 0);
    if (!finalEye) return { ok: false, reached: false, steps: stepsDone };
    return {
        ok: finalEye.distanceTo(targetCenter) <= reach + 0.5,
        reached: finalEye.distanceTo(targetCenter) <= reach + 0.5,
        steps: stepsDone,
    };
    } finally {
        bot.setControlState?.('forward', false);
        bot.setControlState?.('sneak', false);
    }
}

/**
 * Вычищает всю безопасную жилу руды вокруг startPos (BFS по 26 соседям),
 * подходя вплотную и ломая преграды на линии взгляда.
 */
export async function excavateVein(bot, startPos, blockIds, maxToMine, opts = {}) {
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function' || maxToMine <= 0) return 0;
    bot._horizonInterruptedWorkPos = { pos: startPos?.clone ? startPos.clone() : startPos, block: opts.targetBlock || 'iron_ore' };
    const ids = (Array.isArray(blockIds) ? blockIds : [blockIds]).filter(id => id != null);
    if (ids.length === 0) return 0;
    const allowSealable = opts.allowSealable !== false;

    const startVec = startPos instanceof Vec3
        ? startPos.floored()
        : new Vec3(Math.floor(startPos.x), Math.floor(startPos.y), Math.floor(startPos.z));

    const queue = [startVec];
    const visited = new Set([posKey(startVec)]);
    const vein = [];

    while (queue.length > 0 && vein.length < 24) {
        const cur = queue.shift();
        const blk = bot.blockAt(cur);
        if (!blk || !ids.includes(blk.type)) continue;
        const fluidInfo = inspectFluidAdjacency(bot, cur);
        if (fluidInfo.status === 'unsealable') continue;
        if (fluidInfo.status === 'sealable' && !allowSealable) continue;
        vein.push(cur);

        for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
                for (let dz = -1; dz <= 1; dz++) {
                    if (dx === 0 && dy === 0 && dz === 0) continue;
                    const nb = cur.offset(dx, dy, dz);
                    const k = posKey(nb);
                    if (!visited.has(k)) {
                        visited.add(k);
                        queue.push(nb);
                    }
                }
            }
        }
    }

    const toolState = { lastCat: null };
    const edgeBlacklist = opts.edgeBlacklist || getEdgeBlacklist(bot);
    const hardDeadline = Date.now() + (opts.maxDurationMs ?? 45_000);
    let mined = 0;
    const remaining = [...vein];
    while (remaining.length > 0 && mined < maxToMine && !bot.interrupt_code && Date.now() < hardDeadline) {
        await yieldToEventLoop();
        if (!bot?.entity?.position) break;
        const eye = bot.entity.position.offset(0, 1.62, 0);
        remaining.sort((a, b) => eye.distanceTo(a.offset(0.5, 0.5, 0.5)) - eye.distanceTo(b.offset(0.5, 0.5, 0.5)));
        const vp = remaining.shift();
        const fresh = bot.blockAt(vp);
        if (!fresh || !ids.includes(fresh.type)) continue;

        const fluidInfo = inspectFluidAdjacency(bot, vp);
        if (fluidInfo.status === 'unsealable') continue;
        if (fluidInfo.status === 'sealable' && !allowSealable) continue;

        const dist = bot.entity.position.offset(0, 1.62, 0).distanceTo(vp.offset(0.5, 0.5, 0.5));
        if (dist > 2.35) {
            await tunnelDirectToTarget(bot, vp, {
                reach: 2.15,
                maxSteps: 12,
                targetBlock: opts.targetBlock,
                equipForBlock: opts.equipForBlock,
                edgeBlacklist,
            });
        }

        const readyBlk = bot.blockAt(vp);
        if (!readyBlk || !ids.includes(readyBlk.type)) continue;
        if (hasAdjacentFluid(bot, vp)) {
            const sealed = await sealFluidAroundOre(bot, vp);
            if (!sealed || hasAdjacentFluid(bot, vp)) continue;
        }
        if (opts.targetBlock) {
            await ensureInventorySpaceForMining(bot, opts.targetBlock, { minFreeSlots: 1, reservedGoal: opts.reservedGoal });
        }
        let dugOk = await safeFastDig(bot, vp, { equipForBlock: opts.equipForBlock, toolState });
        if (!dugOk) {
            await tunnelDirectToTarget(bot, vp, {
                reach: 1.75,
                maxSteps: 4,
                targetBlock: opts.targetBlock,
                equipForBlock: opts.equipForBlock,
                edgeBlacklist,
            });
            const retryBlk = bot.blockAt(vp);
            if (retryBlk && ids.includes(retryBlk.type)) {
                if (hasAdjacentFluid(bot, vp) && !(await sealFluidAroundOre(bot, vp))) continue;
                dugOk = await safeFastDig(bot, vp, { equipForBlock: opts.equipForBlock, toolState });
            }
        }
        if (dugOk) {
            mined++;
            opts.onBlockMined?.(1);
            if (hasExposedNetherLava(bot, vp)) {
                const plugged = await plugAdjacentFluid(bot, vp, vp);
                if (!plugged) {
                    const botCell = bot.entity.position.floored();
                    edgeBlacklist.recordFailure(botCell, vp, 'nether_fast_lava');
                    break;
                }
            }
            // Короткий шаг прямо к месту выпавшего блока для мгновенного автоподбора лута
            const floorBelow = bot.blockAt(vp.offset(0, -1, 0));
            const headAbove = bot.blockAt(vp.offset(0, 1, 0));
            if (floorBelow && !isAirLike(floorBelow) && !isFluidBlock(floorBelow) &&
                (!headAbove || isAirLike(headAbove)) &&
                !hasAdjacentFluid(bot, vp)) {
                await fastStepIntoCell(bot, vp, { maxMs: 220, fallbackMs: 0 });
            }
            if (typeof bot.nearestEntity === 'function') {
                const isAllowedDrop = (e) => {
                    if (!e || e.name !== 'item' || !e.position) return false;
                    if (bot.entity.position.distanceTo(e.position) > 4.2) return false;
                    const dropName = typeof e.getDroppedItem === 'function' ? e.getDroppedItem()?.name : (e.item?.name || null);
                    return !isInsideTrashedDropZone(bot, e.position, dropName);
                };
                let leftoverDrop = bot.nearestEntity(isAllowedDrop);
                if (!leftoverDrop) {
                    await new Promise(r => setTimeout(r, 60));
                    leftoverDrop = bot.nearestEntity(isAllowedDrop);
                }
                if (leftoverDrop) {
                    await ensureInventorySpaceForMining(bot, opts.targetBlock || 'ore', { minFreeSlots: 2, reservedGoal: opts.reservedGoal });
                    await fastStepIntoCell(bot, leftoverDrop.position, { maxMs: 260, fallbackMs: 0 });
                }
            }
        }
    }

    if (!bot.interrupt_code) bot._horizonInterruptedWorkPos = null;
    return mined;
}

/**
 * Полноценный цикл Baritone-добычи руды:
 * 1) X-Ray поиск в чанках -> 2) 3D A* прокоп вплотную -> 3) зачистка всей жилы (вкл. одиночную лаву) -> 4) Branch Mining.
 */
export async function baritoneMineOre(bot, blockOrFamily, goal = 8, opts = {}) {
    const dimCheck = checkDimensionForOre(bot, blockOrFamily);
    if (!dimCheck.ok) {
        return makeSkillResult({
            ok: false,
            partial: false,
            code: SKILL_CODES.WRONG_DIMENSION,
            recoverable: false,
            count: 0,
            goal,
            message: dimCheck.message,
        });
    }

    const names = expandFamily(blockOrFamily);
    const sample = names[0] || blockOrFamily;
    const profile = getOreProfile(sample) || { targetY: 16, minY: -59, maxY: 128, maxScanDist: 64 };

    if (opts.ensureTool) {
        const toolRes = await opts.ensureTool(bot, sample, opts.sender || null, Boolean(opts.skipAsk));
        if (!toolRes.ok) return makeSkillResult({ ...toolRes, count: 0, goal });
    }

    await ensurePickaxeDurabilityBudget(bot, {
        minTier: getRequiredPickaxeForBlock(sample)?.minTier ?? (sample.includes('diamond') || sample.includes('redstone') || sample.includes('gold') || sample.includes('emerald') ? 3 : 2),
        goal,
        craftSparePickaxe: opts.craftSparePickaxe,
    });

    const ids = names.map(n => bot.registry?.blocksByName?.[n]?.id).filter(id => id != null);
    if (ids.length === 0) {
        return makeSkillResult({
            ok: false,
            partial: false,
            code: SKILL_CODES.INVALID_ARGS,
            recoverable: false,
            count: 0,
            goal,
            message: `Неизвестная руда: ${ruLabel(blockOrFamily)}.`,
        });
    }

    const blacklist = new Set();
    const edgeBlacklist = getEdgeBlacklist(bot);
    const digWatchdog = new StagnationWatchdog();
    const countTargetDrops = () => countTargetDropsInInventory(bot, blockOrFamily);
    const startInvCount = countTargetDrops();
    let sawAnyInvGrowth = false;
    let broken = 0;
    let branchAttempts = 0;
    let deepDescentTries = 0;
    const maxBranchAttempts = opts.maxBranchAttempts ?? (goal >= 16 ? 10 : 5);
    const mineStartAt = Date.now();
    const hardDeadline = mineStartAt + (opts.maxDurationMs ?? Math.min(300_000, Math.max(90_000, goal * 6000)));
    const startHp = Number(bot.health ?? 20);
    const wm = bot._horizonWorldMemory || getWorldMemory(bot);
    const ucbSector = wm.pickBestSectorUCB(0);
    const [ucbDx, ucbDz] = SECTOR_VECTORS[ucbSector] || [1, 0];
    const primaryCard = Math.abs(ucbDx) >= Math.abs(ucbDz)
        ? [Math.sign(ucbDx) || 1, 0]
        : [0, Math.sign(ucbDz) || 1];
    const branchDirs = [
        primaryCard,
        [-primaryCard[1], primaryCard[0]],
        [-primaryCard[0], -primaryCard[1]],
        [primaryCard[1], -primaryCard[0]],
    ];
    let branchDirIdx = 0;
    bot._horizonDecisionLogger?.thought?.('mine_sector_ucb', { block: blockOrFamily, sector: ucbSector, dir: primaryCard });
    const maxIters = Math.max(64, Math.min(240, goal * 3));
    let consecutiveNoProgress = 0;

    const getEffectiveProgress = () => {
        const curInv = countTargetDrops();
        if (curInv > startInvCount) sawAnyInvGrowth = true;
        return sawAnyInvGrowth ? Math.max(0, curInv - startInvCount) : broken;
    };

    const reportOne = () => {
        broken++;
        const curInv = countTargetDrops();
        if (curInv > startInvCount) sawAnyInvGrowth = true;
        const progressNow = sawAnyInvGrowth ? Math.max(0, curInv - startInvCount) : broken;
        opts.onProgress?.(progressNow, goal);
    };

    let timedOut = false;
    try {
        for (let iter = 0; iter < maxIters && getEffectiveProgress() < goal && !bot.interrupt_code; iter++) {
            if (Date.now() >= hardDeadline) {
                timedOut = true;
                break;
            }
        await yieldToEventLoop();
        if (!bot?.entity?.position) break;
        if (opts.ensureTool && iter > 0 && iter % 10 === 0) {
            const toolCheck = await opts.ensureTool(bot, sample, opts.sender || null, true);
            if (!toolCheck.ok) {
                const doneNow = getEffectiveProgress();
                return makeSkillResult({
                    ...toolCheck,
                    ok: false,
                    code: toolCheck.code || SKILL_CODES.MISSING_TOOL,
                    partial: doneNow > 0,
                    count: doneNow,
                    goal,
                    message: toolCheck.message || `Нужна подходящая кирка для ${ruLabel(blockOrFamily)}.`,
                });
            }
        }
        let xrayList = scanOresXRay(bot, ids, {
            maxDistance: profile.maxScanDist,
            blacklist,
            fullScan: iter > 0,
            allowSealable: false,
        });
        if (xrayList.length === 0) {
            xrayList = scanOresXRay(bot, ids, {
                maxDistance: profile.maxScanDist,
                blacklist,
                fullScan: iter > 0,
                allowSealable: true,
            });
        }

        if (xrayList.length > 0 && consecutiveNoProgress < 3) {
            const invBeforeVein = countTargetDrops();
            await ensureInventorySpaceForMining(bot, blockOrFamily, { minFreeSlots: 2, reservedGoal: startInvCount + goal });
            const best = xrayList[0];
            const distBefore = bot.entity.position.distanceTo(best.pos);
            const tunnelRes = await tunnelDirectToTarget(bot, best.pos, {
                reach: 2.15,
                maxSteps: 48,
                blockIds: ids,
                targetBlock: blockOrFamily,
                equipForBlock: opts.equipForBlock,
                edgeBlacklist,
            });
            const distAfter = bot.entity.position.distanceTo(best.pos);
            const readyToExcavate = Boolean(tunnelRes.reached || tunnelRes.spottedPos || distAfter <= 4.5);

            if (!readyToExcavate) {
                const blockedOrStalled = tunnelRes.reason === 'blocked' || tunnelRes.reason === 'stalled' || tunnelRes.reason === 'stagnation' || tunnelRes.reason === 'nether_fast_lava' || distAfter >= distBefore - 3;
                if (blockedOrStalled) {
                    blacklist.add(posKey(best.pos));
                    edgeBlacklist.recordFailure(bot.entity.position, best.pos, tunnelRes.reason || 'blocked');
                    consecutiveNoProgress++;
                    if (consecutiveNoProgress >= 3) {
                        branchDirIdx++;
                        await new Promise(r => setTimeout(r, 80));
                    }
                } else {
                    consecutiveNoProgress = 0;
                }
                continue;
            }

            consecutiveNoProgress = 0;
            const targetPos = tunnelRes.spottedPos || best.pos;
            const remainingNeeded = Math.max(1, goal - getEffectiveProgress());
            const minedNow = await excavateVein(bot, targetPos, ids, remainingNeeded, {
                targetBlock: blockOrFamily,
                equipForBlock: opts.equipForBlock,
                onBlockMined: reportOne,
                edgeBlacklist,
                reservedGoal: startInvCount + goal,
            });
            if (minedNow > 0) {
                await opts.pickupItems?.(bot, null, 3.2);
                const curInvAfter = await waitForMiningPickupOrDelta(bot, countTargetDrops, invBeforeVein, 220);
                if (curInvAfter > startInvCount) {
                    sawAnyInvGrowth = true;
                    opts.onProgress?.(Math.max(0, curInvAfter - startInvCount), goal);
                }
                await ensureInventorySpaceForMining(bot, blockOrFamily, { minFreeSlots: 2, reservedGoal: startInvCount + goal });
            } else {
                blacklist.add(posKey(targetPos));
            }
            const digStag = digWatchdog.observeDig({
                blockPos: targetPos,
                invCount: countTargetDrops(),
                bot,
            });
            if (digStag.stagnant) {
                blacklist.add(posKey(targetPos));
                branchDirIdx++;
            }
            continue;
        }
        consecutiveNoProgress = 0;

        // Если бот сильно выше пояса спавна этой руды — спускаемся глубже, не сжигая попытки branch mining
        const cur = new Vec3(
            Math.floor(bot.entity.position.x),
            Math.floor(bot.entity.position.y),
            Math.floor(bot.entity.position.z)
        );
        const [bx, bz] = branchDirs[branchDirIdx % branchDirs.length];

        if (maxBranchAttempts > 0 && cur.y > profile.maxY + 4 && deepDescentTries < 4) {
            deepDescentTries++;
            branchDirIdx++;
            const yStepTarget = new Vec3(cur.x + bx * 18, profile.targetY, cur.z + bz * 18);
            await tunnelDirectToTarget(bot, yStepTarget, {
                reach: 2.5,
                maxSteps: 40,
                blockIds: ids,
                targetBlock: blockOrFamily,
                equipForBlock: opts.equipForBlock,
                edgeBlacklist,
            });
            continue;
        }

        // Branch mining на оптимальной высоте Y, если в загруженных чанках руды пока нет
        if (branchAttempts >= maxBranchAttempts) break;
        branchAttempts++;
        branchDirIdx++;

        if (Math.abs(cur.y - profile.targetY) > 4) {
            const yStepTarget = new Vec3(cur.x + bx * 14, profile.targetY, cur.z + bz * 14);
            await tunnelDirectToTarget(bot, yStepTarget, {
                reach: 2.5,
                maxSteps: 36,
                blockIds: ids,
                targetBlock: blockOrFamily,
                equipForBlock: opts.equipForBlock,
                edgeBlacklist,
            });
        } else {
            for (let seg = 0; seg < 24 && getEffectiveProgress() < goal && !bot.interrupt_code; seg++) {
                if (Date.now() >= hardDeadline) { timedOut = true; break; }
                if (!bot?.entity?.position) break;
                const here = new Vec3(
                    Math.floor(bot.entity.position.x),
                    Math.floor(bot.entity.position.y),
                    Math.floor(bot.entity.position.z)
                );
                const segRes = await tunnelDirectToTarget(bot, here.offset(bx * 2, 0, bz * 2), {
                    reach: 1.5,
                    maxSteps: 2,
                    maxDurationMs: Math.max(1000, hardDeadline - Date.now()),
                    blockIds: ids,
                    targetBlock: blockOrFamily,
                    equipForBlock: opts.equipForBlock,
                    edgeBlacklist,
                });
                if (segRes.spottedPos) break;
                if (seg % 4 === 3) {
                    await yieldToEventLoop();
                    const spotted = scanOresXRay(bot, ids, { nearDist: 48, maxDistance: profile.maxScanDist, blacklist, allowSealable: true });
                    if (spotted.length > 0) break;
                }
                if (!segRes.ok && (segRes.reason === 'blocked' || segRes.reason === 'nether_fast_lava')) break;
            }
        }
    }
    } finally {
        bot.setControlState?.('forward', false);
        bot.setControlState?.('sneak', false);
        bot.pathfinder?.setGoal?.(null);
    }

    const finalCount = getEffectiveProgress();
    const elapsedMin = Math.max(0.25, (Date.now() - mineStartAt) / 60000);
    const hpLost = Math.max(0, startHp - Number(bot.health ?? startHp));
    if (bot._horizonWorldMemory || wm.data) {
        wm.updateSectorBandit(ucbSector, finalCount, elapsedMin, hpLost);
    }
    const completed = finalCount >= goal;
    return makeSkillResult({
        ok: completed,
        partial: finalCount > 0 && !completed,
        code: completed ? SKILL_CODES.OK : (timedOut ? SKILL_CODES.TIMEOUT : (finalCount > 0 ? SKILL_CODES.PARTIAL : SKILL_CODES.NOT_FOUND)),
        count: finalCount,
        goal,
        message: completed
            ? `Добыл ${ruLabel(blockOrFamily)}: ${finalCount}/${goal}.`
            : (finalCount > 0
                ? `Не удалось добыть полностью: добыл ${ruLabel(blockOrFamily)} только ${finalCount}/${goal}.`
                : `Не удалось найти или добыть ${ruLabel(blockOrFamily)} поблизости.`),
    });
}
