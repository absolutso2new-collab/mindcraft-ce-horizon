// Навыки работы с сундуками, инвентарём хранилищ и переплавкой (выделены из horizon_skills.js с полным ре-экспортом фасада)

import * as skills from '../../agent/library/skills.js';
import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import {
    matchesFamily,
    findMatchingInventoryItems,
    getDropCandidatesForBlock,
    ruLabel,
} from '../mc_ru_dict.js';
import {
    findNearbyWorkstation,
    pickBestSmeltingFuel,
} from '../craft_planner.js';
import { SKILL_CODES, makeSkillResult, withTimeout } from '../skill_result.js';
import { getWorldMemory, getDimensionName, isStorageBlock } from '../world_memory.js';
import {
    createSafeMovements,
    walkToNear,
    collectResourceSmart,
    craftSmart,
    pickupItems,
} from '../horizon_skills.js';
import { hasNearbyPiglin } from './coop_skills.js';

const { GoalNear } = pf.goals;

export function snapshotContainerToWorldMemory(bot, chestBlk, container) {
    if (!bot || !chestBlk?.position) return null;
    const wm = getWorldMemory(bot);
    const items = container?.containerItems?.() || [];
    const rec = wm.indexContainer(bot, chestBlk.position, chestBlk.name || 'chest', items);
    bot._horizonWorkingMemory?.updateFocus?.({ lastChestPos: chestBlk.position });
    return rec;
}

export function verifyAndGetStorageBlock(bot, pos) {
    if (!bot || !pos) return null;
    const vec = pos instanceof Vec3 ? pos : new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    const blk = bot.blockAt?.(vec);
    if (blk && !isStorageBlock(blk)) {
        getWorldMemory(bot).invalidateContainer(bot, vec);
        return null;
    }
    return blk || { name: 'chest', position: vec };
}

export function isProtectedUtilityItem(itemName) {
    if (!itemName) return false;
    if (['totem_of_undying', 'shield', 'torch', 'mace', 'trident', 'bow', 'crossbow', 'elytra'].includes(itemName)) {
        return true;
    }
    if (/_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$/.test(itemName)) {
        return true;
    }
    return matchesFamily('food', itemName);
}

export function findNearestStorage(bot) {
    const names = ['chest', 'trapped_chest', 'barrel'];
    const ids = names.map(n => bot.registry?.blocksByName?.[n]?.id).filter(Boolean);
    if (ids.length === 0 || typeof bot.findBlock !== 'function') return null;
    return bot.findBlock({ matching: ids, maxDistance: 32 });
}

export async function depositAllToChest(bot) {
    let chest = null;
    if (bot._horizonTargetChestPos) {
        chest = verifyAndGetStorageBlock(bot, bot._horizonTargetChestPos);
        bot._horizonTargetChestPos = null;
    }
    if (!chest) {
        chest = findNearestStorage(bot);
    }
    if (!chest) {
        const wm = getWorldMemory(bot);
        const known = wm.findNearestKnownContainers(getDimensionName(bot), bot.entity?.position || null, 96);
        for (const rec of known) {
            const verified = verifyAndGetStorageBlock(bot, rec.pos);
            if (verified) {
                chest = verified;
                break;
            }
        }
    }
    if (!chest) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.NOT_FOUND, message: 'Рядом нет сундука или бочки (в радиусе 32 бл.).' });
    }
    const items = (bot.inventory?.items?.() || []).filter(i => !isProtectedUtilityItem(i.name));
    if (items.length === 0) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.MISSING_ITEM, message: 'Складывать нечего — в инвентаре только снаряжение и еда.' });
    }

    if (bot.entity.position.distanceTo(chest.position) > 3.5) {
        try {
            bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: false }));
            await withTimeout(
                bot.pathfinder.goto(new GoalNear(chest.position.x, chest.position.y, chest.position.z, 2.2)),
                10000,
                () => null
            );
        } catch {
            // try open anyway if close
        }
        bot.pathfinder?.setGoal?.(null);
    }

    const verifiedChest = verifyAndGetStorageBlock(bot, chest.position);
    if (!verifiedChest) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.NOT_FOUND, message: 'Сундук по указанным координатам больше не существует.' });
    }
    const container = await withTimeout(Promise.resolve(bot.openContainer(verifiedChest)), 4500, () => null);
    if (!container) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.TIMEOUT, message: 'Не удалось открыть сундук (таймаут).' });
    }
    let deposited = 0;
    try {
        for (const stack of items) {
            if (bot.interrupt_code) break;
            try {
                await container.deposit(stack.type, null, stack.count);
                deposited += stack.count;
            } catch {
                // ignore full chest slot errors
            }
        }
    } finally {
        snapshotContainerToWorldMemory(bot, verifiedChest, container);
        await container.close?.();
    }

    return makeSkillResult({
        ok: deposited > 0,
        code: deposited > 0 ? SKILL_CODES.OK : SKILL_CODES.INV_FULL,
        count: deposited,
        message: deposited > 0
            ? `Сложил в сундук ${deposited} шт. ресурсов (снаряжение и еду оставил при себе).`
            : 'Не удалось сложить вещи — возможно, сундук переполнен.',
    });
}

export async function takeCategoryFromChest(bot, itemOrCategory, count = 64) {
    const wm = getWorldMemory(bot);
    const dim = getDimensionName(bot);
    const dropCandidates = getDropCandidatesForBlock(itemOrCategory);
    const isWantedItem = (name) => name === itemOrCategory || dropCandidates.includes(name) || matchesFamily(itemOrCategory, name);

    const openAndWithdraw = async (targetChest, wantCount) => {
        const verified = verifyAndGetStorageBlock(bot, targetChest.position);
        if (!verified) return { taken: 0, invalidated: true };
        if (bot.entity.position.distanceTo(verified.position) > 3.5) {
            try {
                bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: false }));
                await withTimeout(
                    bot.pathfinder.goto(new GoalNear(verified.position.x, verified.position.y, verified.position.z, 2.2)),
                    10000,
                    () => null
                );
            } catch {
                // ignore
            }
            bot.pathfinder?.setGoal?.(null);
        }
        const stillThere = verifyAndGetStorageBlock(bot, verified.position);
        if (!stillThere) return { taken: 0, invalidated: true };

        const container = await withTimeout(Promise.resolve(bot.openContainer(stillThere)), 4500, () => null);
        if (!container) return { taken: 0, invalidated: false };
        let taken = 0;
        let remaining = wantCount;
        try {
            const list = (container.containerItems?.() || []).filter(i => isWantedItem(i.name));
            for (const stack of list) {
                if (remaining <= 0 || bot.interrupt_code) break;
                const takeCount = Math.min(stack.count, remaining);
                try {
                    await container.withdraw(stack.type, null, takeCount);
                    taken += takeCount;
                    remaining -= takeCount;
                } catch {
                    // ignore
                }
            }
        } finally {
            snapshotContainerToWorldMemory(bot, stillThere, container);
            await container.close?.();
        }
        return { taken, invalidated: false };
    };

    let taken = 0;
    let remaining = Math.max(1, Number(count) || 64);
    const visitedKeys = new Set();

    const knownMatches = wm.findContainersWithItem(itemOrCategory, dim, bot.entity?.position || null, 96);
    for (const rec of knownMatches) {
        if (remaining <= 0 || bot.interrupt_code) break;
        const k = `${rec.pos.x},${rec.pos.y},${rec.pos.z}`;
        visitedKeys.add(k);
        const res = await openAndWithdraw({ position: new Vec3(rec.pos.x, rec.pos.y, rec.pos.z) }, remaining);
        taken += res.taken;
        remaining -= res.taken;
    }

    if (remaining > 0 && !bot.interrupt_code) {
        const nearest = findNearestStorage(bot);
        if (nearest) {
            const nk = `${Math.floor(nearest.position.x)},${Math.floor(nearest.position.y)},${Math.floor(nearest.position.z)}`;
            if (!visitedKeys.has(nk)) {
                const res = await openAndWithdraw(nearest, remaining);
                taken += res.taken;
                remaining -= res.taken;
            }
        } else if (knownMatches.length === 0) {
            return makeSkillResult({ ok: false, code: SKILL_CODES.NOT_FOUND, message: 'Рядом нет сундука или бочки.' });
        }
    }

    return makeSkillResult({
        ok: taken > 0,
        code: taken > 0 ? SKILL_CODES.OK : SKILL_CODES.NOT_FOUND,
        count: taken,
        message: taken > 0
            ? `Взял из сундука ${ruLabel(itemOrCategory)} (${taken} шт.).`
            : `В сундуке не найдено: ${ruLabel(itemOrCategory)}.`,
    });
}

export async function collectAndStore(bot, blockOrFamily, count = 8, sender = null, opts = {}) {
    const goal = Math.max(1, Math.min(640, Number(count) || 8));
    const mineRes = await collectResourceSmart(bot, blockOrFamily, goal, sender, false, opts);
    if (mineRes?.status === 'need_ingredients') return mineRes;
    await pickupItems(bot, null, 10);

    const dropCandidates = getDropCandidatesForBlock(blockOrFamily);
    const chest = findNearestStorage(bot);
    if (!chest) {
        return { ok: false, message: `${mineRes.message} Но рядом нет сундука, чтобы сложить.` };
    }

    if (bot.entity.position.distanceTo(chest.position) > 3.5) {
        try {
            bot.pathfinder.setMovements(createSafeMovements(bot, { canDig: false, allowSprinting: false }));
            await withTimeout(
                bot.pathfinder.goto(new GoalNear(chest.position.x, chest.position.y, chest.position.z, 2.2)),
                12000,
                () => null
            );
        } catch {
            // ignore
        }
        bot.pathfinder?.setGoal?.(null);
    }

    const container = await withTimeout(Promise.resolve(bot.openContainer(chest)), 4500, () => null);
    if (!container) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.TIMEOUT, message: 'Не удалось открыть сундук для сохранения ресурсов.' });
    }
    let stored = 0;
    try {
        for (const cand of dropCandidates) {
            for (const stack of findMatchingInventoryItems(bot, cand)) {
                try {
                    await container.deposit(stack.type, null, stack.count);
                    stored += stack.count;
                } catch {
                    // ignore
                }
            }
        }
    } finally {
        snapshotContainerToWorldMemory(bot, chest, container);
        await container.close?.();
    }

    if (mineRes.partial) {
        return {
            ok: false,
            partial: true,
            count: stored,
            message: stored > 0
                ? `Не удалось добыть полностью (${mineRes.count}/${goal}): сложил в сундук ${ruLabel(blockOrFamily)} (${stored} шт.).`
                : `${mineRes.message} Но не смог сложить в сундук.`,
        };
    }
    return {
        ok: stored > 0,
        count: stored,
        message: stored > 0
            ? `Добыл и сложил в сундук ${ruLabel(blockOrFamily)} (${stored} шт.).`
            : `Добыл ${ruLabel(blockOrFamily)}, но не смог сложить в сундук.`,
    };
}

export async function smeltAllOres(bot) {
    const rawNames = ['raw_iron', 'raw_gold', 'raw_copper'];
    const items = bot.inventory?.items?.() || [];
    const totals = new Map();
    for (const item of items) {
        if (rawNames.includes(item.name)) {
            totals.set(item.name, (totals.get(item.name) || 0) + item.count);
        }
    }
    if (totals.size === 0) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.NOT_FOUND, message: 'В инвентаре нет сырой руды для переплавки.' });
    }

    const hasFurnaceNearby = findNearbyWorkstation(bot, 'furnace', 20);
    if (hasFurnaceNearby?.position) {
        getWorldMemory(bot).recordStation(bot, hasFurnaceNearby.position, 'furnace');
        bot._horizonWorkingMemory?.updateFocus?.({ lastFurnacePos: hasFurnaceNearby.position });
    }
    const hasFurnaceInv = items.some(i => i.name === 'furnace');
    if (!hasFurnaceNearby && !hasFurnaceInv) {
        await craftSmart(bot, 'furnace', 1, null, true);
    }

    const fuel = pickBestSmeltingFuel(bot);
    if (!fuel && !hasFurnaceNearby) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_FUEL,
            message: 'Нет топлива для переплавки (угля, древесного угля, досок или палок).',
        });
    }

    let smeltedAny = false;
    const summary = [];
    for (const [rawName, qty] of totals.entries()) {
        if (bot.interrupt_code) break;
        const ok = await skills.smeltItem(bot, rawName, qty);
        if (ok) {
            smeltedAny = true;
            summary.push(`${ruLabel(rawName)} x${qty}`);
        }
    }

    return makeSkillResult({
        ok: smeltedAny,
        code: smeltedAny ? SKILL_CODES.OK : (fuel ? SKILL_CODES.FAILED : SKILL_CODES.MISSING_FUEL),
        message: smeltedAny
            ? `Переплавил: ${summary.join(', ')}.`
            : 'Не удалось переплавить руду (проверь наличие печи и топлива: угля или дерева).',
    });
}

export async function takeAllFromChest(bot) {
    const chest = findNearestStorage(bot);
    if (!chest) return { ok: false, message: 'Рядом нет сундука или бочки.' };
    await walkToNear(bot, chest.position, 2.2, 10000);
    const container = await withTimeout(Promise.resolve(bot.openContainer(chest)), 4500, () => null);
    if (!container) return { ok: false, message: 'Не удалось открыть сундук или бочку.' };
    let taken = 0;
    try {
        for (const stack of [...(container.containerItems?.() || [])]) {
            if (bot.interrupt_code) break;
            if ((bot.inventory?.emptySlotCount?.() ?? 1) <= 0) break;
            try {
                await container.withdraw(stack.type, null, stack.count);
                taken += stack.count;
            } catch {
                // ignore full inventory
            }
        }
    } finally {
        snapshotContainerToWorldMemory(bot, chest, container);
        await container.close?.();
    }
    return {
        ok: taken > 0,
        count: taken,
        message: taken > 0 ? `Забрал из сундука всё (${taken} шт.).` : 'Сундук пуст или в инвентаре нет места.',
    };
}

const TRANSPARENT_ABOVE_CHEST = new Set([
    'air', 'cave_air', 'void_air', 'glass', 'glass_pane', 'torch', 'wall_torch', 'lantern',
    'chest', 'trapped_chest', 'ender_chest', 'barrel', 'carpet', 'water', 'lava', 'sign',
]);

export function classifyStorageCategory(itemName) {
    if (!itemName) return 'misc';
    const n = String(itemName);
    if (/^(?:raw_|netherite_scrap|ancient_debris|diamond|emerald|coal|charcoal|redstone|lapis_lazuli|quartz|amethyst_shard|gold_nugget|iron_nugget)$|_(?:ore|ingot)$/.test(n)) {
        return 'ores';
    }
    if (matchesFamily('food', n) || /^(?:wheat|carrot|potato|beef|porkchop|chicken|mutton|cod|salmon|bread|apple|baked_potato|cooked_|golden_apple|golden_carrot)/.test(n)) {
        return 'food';
    }
    if (/_(sword|pickaxe|axe|shovel|hoe|helmet|chestplate|leggings|boots)$|^(?:bow|crossbow|shield|arrow|totem_of_undying|elytra|trident|mace)$/.test(n)) {
        return 'gear';
    }
    if (/^(?:dirt|cobblestone|cobbled_deepslate|stone|deepslate|sand|red_sand|gravel|andesite|diorite|granite|tuff|netherrack|obsidian|glass|bricks|clay)|_(?:planks|log|stem|stairs|slab|wool|terracotta|concrete)$/.test(n)) {
        return 'blocks';
    }
    return 'misc';
}

export function isChestBlockedAbove(bot, pos) {
    if (!bot?.blockAt || !pos) return false;
    const above = bot.blockAt(new Vec3(Math.floor(pos.x), Math.floor(pos.y) + 1, Math.floor(pos.z)));
    if (!above || !above.name) return false;
    if (TRANSPARENT_ABOVE_CHEST.has(above.name)) return false;
    if (/_(?:slab|stairs|leaves|glass|pane|carpet|sign|fence|trapdoor|bed)$/.test(above.name)) return false;
    return above.boundingBox === 'block';
}

export function deduplicateDoubleChests(bot, chestBlocks) {
    const byKey = new Map();
    for (const blk of chestBlocks) {
        if (!blk?.position) continue;
        const k = `${Math.floor(blk.position.x)},${Math.floor(blk.position.y)},${Math.floor(blk.position.z)}`;
        byKey.set(k, blk);
    }
    const used = new Set();
    const logical = [];
    for (const [k, blk] of byKey.entries()) {
        if (used.has(k)) continue;
        used.add(k);
        let partner = null;
        if (blk.name === 'chest') {
            const props = typeof blk.getProperties === 'function' ? blk.getProperties() : (blk._properties || {});
            const facing = props.facing || null;
            const ctype = props.type || null;
            if (!ctype || ctype === 'left' || ctype === 'right') {
                const bx = Math.floor(blk.position.x);
                const by = Math.floor(blk.position.y);
                const bz = Math.floor(blk.position.z);
                for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                    const pk = `${bx + dx},${by},${bz + dz}`;
                    if (used.has(pk)) continue;
                    const cand = byKey.get(pk);
                    if (!cand || cand.name !== 'chest') continue;
                    const cProps = typeof cand.getProperties === 'function' ? cand.getProperties() : (cand._properties || {});
                    const sameFacing = !facing || !cProps.facing || facing === cProps.facing;
                    const complementary = !ctype || !cProps.type || (ctype === 'left' && cProps.type === 'right') || (ctype === 'right' && cProps.type === 'left');
                    if (sameFacing && complementary) {
                        partner = cand;
                        used.add(pk);
                        break;
                    }
                }
            }
        }
        logical.push({ primary: blk, secondary: partner, key: k });
    }
    return logical;
}

function findItemFrameCategoryForChest(bot, pos) {
    if (!bot?.entities || !pos) return null;
    for (const ent of Object.values(bot.entities)) {
        if (!ent?.position) continue;
        if (ent.name !== 'item_frame' && ent.name !== 'glow_item_frame') continue;
        if (ent.position.distanceTo(pos) <= 1.35) {
            const frameItem = ent.itemFrameItem || ent.heldItem || ent.item || null;
            let itemName = typeof frameItem === 'string' ? frameItem : frameItem?.name;
            if (!itemName && ent.metadata?.[9]) {
                const slot = ent.metadata[9];
                const id = slot?.itemId ?? slot?.id;
                if (id != null) itemName = bot.registry?.items?.[id]?.name;
            }
            if (itemName) return classifyStorageCategory(itemName);
        }
    }
    return null;
}

const CATEGORY_SORT_ORDER = { gear: 0, ores: 1, food: 2, blocks: 3, misc: 4 };

function itemsCanStackTogether(a, b) {
    if (!a || !b || a.type !== b.type || a.metadata !== b.metadata) return false;
    const maxStack = Number(a.stackSize || 64);
    if (maxStack <= 1) return false;
    if ((a.components?.length || 0) !== (b.components?.length || 0)) return false;
    if (a.components?.length > 0 || b.components?.length > 0) {
        return JSON.stringify(a.components) === JSON.stringify(b.components);
    }
    return JSON.stringify(a.nbt || null) === JSON.stringify(b.nbt || null);
}

/**
 * Аккуратная сортировка вещей внутри одного открытого сундука/бочки:
 * 1) объединяет неполные одинаковые стаки;
 * 2) раскладывает по категориям (gear -> ores -> food -> blocks -> misc), алфавиту и убыванию размера.
 */
export async function sortSingleContainerInPlace(bot, container) {
    const start = 0;
    const end = Number(container?.inventoryStart ?? 27);
    const readSlots = () => {
        const list = [];
        for (let s = start; s < end; s++) {
            list.push(container?.slots?.[s] || null);
        }
        return list;
    };
    const initialNonEmpty = readSlots().filter(Boolean);
    if (initialNonEmpty.length === 0) {
        return { empty: true, slotsUsed: 0, merged: 0, moved: 0 };
    }
    if (typeof bot?.clickWindow !== 'function') {
        return { empty: false, slotsUsed: initialNonEmpty.length, merged: 0, moved: 0 };
    }

    let merged = 0;
    let moved = 0;
    const click = async (slot) => {
        await withTimeout(Promise.resolve(bot.clickWindow(slot, 0, 0)), 1500, () => null);
    };

    // 1. Объединяем неполные одинаковые стаки
    let desired = [];
    try {
    for (let i = start; i < end; i++) {
        const target = container.slots?.[i];
        const maxStack = Number(target?.stackSize || 64);
        if (!target || target.count >= maxStack) continue;
        for (let j = i + 1; j < end; j++) {
            const src = container.slots?.[j];
            if (!src || !itemsCanStackTogether(target, src)) continue;
            try {
                await click(j);
                await click(i);
                if (bot.inventory?.selectedItem || (container.selectedItem)) {
                    await click(j);
                }
                merged++;
            } catch {
                break;
            }
            const updatedTarget = container.slots?.[i];
            if (!updatedTarget || updatedTarget.count >= maxStack) break;
        }
    }

    // 2. Вычисляем желаемый порядок слотов и переставляем через safe swap
    const currentItems = [];
    for (let s = start; s < end; s++) {
        const it = container.slots?.[s];
        if (it) currentItems.push(it);
    }
    desired = [...currentItems].sort((a, b) => {
        const ca = CATEGORY_SORT_ORDER[classifyStorageCategory(a.name)] ?? 9;
        const cb = CATEGORY_SORT_ORDER[classifyStorageCategory(b.name)] ?? 9;
        if (ca !== cb) return ca - cb;
        const na = String(a.name || '');
        const nb = String(b.name || '');
        if (na !== nb) return na.localeCompare(nb);
        return (Number(b.count) || 0) - (Number(a.count) || 0);
    });

    const sameItemExact = (a, b) => {
        if (!a || !b) return false;
        if (a.type !== b.type || a.name !== b.name || a.count !== b.count) return false;
        if ((a.durabilityUsed ?? null) !== (b.durabilityUsed ?? null)) return false;
        if ((a.components?.length || 0) !== (b.components?.length || 0)) return false;
        if (a.nbt || b.nbt) {
            try {
                if (JSON.stringify(a.nbt || null) !== JSON.stringify(b.nbt || null)) return false;
            } catch { /* ignore */ }
        }
        return true;
    };

    for (let targetSlot = 0; targetSlot < desired.length; targetSlot++) {
        const want = desired[targetSlot];
        const cur = container.slots?.[targetSlot];
        if (cur && (sameItemExact(cur, want) || (cur.type === want.type && cur.count === want.count && itemsCanStackTogether(cur, want)))) {
            continue;
        }
        let fromSlot = -1;
        for (let s = targetSlot + 1; s < end; s++) {
            const cand = container.slots?.[s];
            if (cand && sameItemExact(cand, want)) {
                fromSlot = s;
                break;
            }
        }
        if (fromSlot === -1) continue;
        try {
            await click(fromSlot);
            await click(targetSlot);
            if (bot.inventory?.selectedItem || container.selectedItem) {
                await click(fromSlot);
            }
            moved++;
        } catch {
            // keep safe if window rejects click
        }
    }
    } finally {
        // Если на курсоре остался предмет после таймаута/ошибки — возвращаем в свободный слот (сундука или инвентаря)
        if (bot.inventory?.selectedItem || container.selectedItem) {
            const totalSlots = container.slots?.length ?? end;
            for (let s = start; s < totalSlots; s++) {
                if (!container.slots?.[s]) {
                    try { await click(s); } catch { /* ignore */ }
                    break;
                }
            }
        }
    }

    return {
        empty: false,
        slotsUsed: desired.length,
        merged,
        moved,
    };
}

function findSortableLogicalChests(bot, radius = 20) {
    const foundPositions = typeof bot?.findBlocks === 'function'
        ? bot.findBlocks({
            matching: (blk) => blk?.name === 'chest' || blk?.name === 'barrel' || blk?.name === 'trapped_chest' || blk?.name === 'ender_chest',
            maxDistance: radius,
            count: 48,
        })
        : [];

    let skippedBlocked = 0;
    let skippedUnsafe = 0;
    const rawChests = [];
    for (const p of foundPositions) {
        const blk = bot.blockAt?.(p);
        if (!blk) continue;
        if (blk.name === 'trapped_chest' || blk.name === 'ender_chest') {
            skippedUnsafe++;
            continue;
        }
        rawChests.push(blk);
    }

    const dedupedChests = deduplicateDoubleChests(bot, rawChests);
    const logicalChests = [];
    for (const lc of dedupedChests) {
        const primaryBlocked = lc.primary?.name === 'chest' && isChestBlockedAbove(bot, lc.primary.position);
        const secondaryBlocked = lc.secondary?.name === 'chest' && isChestBlockedAbove(bot, lc.secondary.position);
        if (primaryBlocked || secondaryBlocked) {
            skippedBlocked++;
            continue;
        }
        logicalChests.push(lc);
    }
    if (bot?.entity?.position) {
        logicalChests.sort((a, b) =>
            bot.entity.position.distanceTo(a.primary.position) - bot.entity.position.distanceTo(b.primary.position)
        );
    }
    return { logicalChests, skippedBlocked, skippedUnsafe };
}

export function countNearbySortChests(bot, radius = 20) {
    return findSortableLogicalChests(bot, radius).logicalChests.length;
}

/**
 * Авто-сортировка сундуков на базе: склейка двойных сундуков, пропуск заблокированных/ender/trapped,
 * режим 'nearest' (1 ближайший, сортировка внутри), 'nearest_group' (до 3 ближайших) или 'all' (все непустые),
 * тегирование по item_frame, перенос малыми партиями <= 4 стаков при нехватке места.
 */
export async function sortChestsSmart(bot, radius = 20, mode = 'all') {
    if (hasNearbyPiglin(bot, 16)) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.UNSAFE,
            message: 'Рядом пиглины в Незере (<= 16 бл.) — открывать сундуки сейчас небезопасно!',
        });
    }

    const { logicalChests: allLogicalChests, skippedBlocked, skippedUnsafe } = findSortableLogicalChests(bot, radius);
    if (allLogicalChests.length === 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            skippedBlocked,
            skippedUnsafe,
            logicalCount: 0,
            message: 'Нет доступных сундуков или бочек для сортировки.',
        });
    }

    const normMode = String(mode || 'all').toLowerCase();
    // Режим 1: один ближайший сундук — аккуратная внутренняя сортировка вещей
    if (normMode === 'nearest' || normMode === 'single') {
        const entry = allLogicalChests[0];
        if (bot.entity.position.distanceTo(entry.primary.position) > 3.5) {
            await walkToNear(bot, entry.primary.position, 2.2, 7000);
        }
        const container = await withTimeout(Promise.resolve(bot.openContainer?.(entry.primary)), 4000, () => null);
        if (!container) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.TIMEOUT,
                logicalCount: allLogicalChests.length,
                message: 'Не удалось открыть ближайший сундук.',
            });
        }
        let sortRes;
        try {
            sortRes = await sortSingleContainerInPlace(bot, container);
            snapshotContainerToWorldMemory(bot, entry.primary, container);
        } finally {
            await container.close?.();
        }
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            logicalCount: 1,
            emptyCount: sortRes.empty ? 1 : 0,
            movedStacks: sortRes.moved + sortRes.merged,
            message: sortRes.empty
                ? 'Ближайший сундук пуст — сортировать нечего.'
                : `Аккуратно отсортировал ближайший сундук (слотов с вещами: ${sortRes.slotsUsed}, объединено: ${sortRes.merged}, переставлено: ${sortRes.moved}).`,
        });
    }

    const logicalChests = normMode === 'nearest_group'
        ? allLogicalChests.slice(0, 3)
        : allLogicalChests;

    // 1. Сканируем содержимое, сортируем внутри непустых и отсеиваем пустые сундуки
    const scanned = [];
    let emptyCount = 0;
    let internalMoves = 0;
    for (const entry of logicalChests) {
        if (bot.interrupt_code) break;
        if (bot.entity.position.distanceTo(entry.primary.position) > 3.5) {
            await walkToNear(bot, entry.primary.position, 2.2, 7000);
        }
        const container = await withTimeout(Promise.resolve(bot.openContainer?.(entry.primary)), 4000, () => null);
        if (!container) continue;
        let items = [];
        try {
            items = [...(container.containerItems?.() || [])];
            if (items.length === 0) {
                emptyCount++;
                snapshotContainerToWorldMemory(bot, entry.primary, container);
                continue;
            }
            const inPlace = await sortSingleContainerInPlace(bot, container);
            internalMoves += inPlace.moved + inPlace.merged;
            items = [...(container.containerItems?.() || [])];
            snapshotContainerToWorldMemory(bot, entry.primary, container);
        } finally {
            await container.close?.();
        }
        let category = findItemFrameCategoryForChest(bot, entry.primary.position) ||
            (entry.secondary ? findItemFrameCategoryForChest(bot, entry.secondary.position) : null);
        if (!category) {
            const counts = {};
            for (const it of items) {
                const cat = classifyStorageCategory(it.name);
                counts[cat] = (counts[cat] || 0) + (it.count || 1);
            }
            category = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || 'misc';
        }
        scanned.push({ ...entry, category, items });
    }

    if (scanned.length === 0) {
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            logicalCount: logicalChests.length,
            emptyCount,
            nonEmptyCount: 0,
            movedStacks: 0,
            message: `Проверил ${logicalChests.length} сундуков — все пустые, сортировать нечего.`,
        });
    }

    // Находим целевой сундук для каждой категории
    const targetByCat = new Map();
    for (const s of scanned) {
        if (!targetByCat.has(s.category)) targetByCat.set(s.category, s);
    }

    // 2. Переносим лишние предметы малыми партиями (макс. 4 стака за раз)
    let movedStacks = 0;
    for (const src of scanned) {
        if (bot.interrupt_code) break;
        const misplaced = src.items.filter(it => {
            const cat = classifyStorageCategory(it.name);
            const dest = targetByCat.get(cat);
            return dest && dest.key !== src.key;
        });
        if (misplaced.length === 0) continue;

        // Группируем по целевому сундуку
        const byDest = new Map();
        for (const it of misplaced) {
            const dest = targetByCat.get(classifyStorageCategory(it.name));
            if (!dest || dest.key === src.key) continue;
            if (!byDest.has(dest.key)) byDest.set(dest.key, { dest, stacks: [] });
            byDest.get(dest.key).stacks.push(it);
        }

        for (const { dest, stacks } of byDest.values()) {
            let offset = 0;
            while (offset < stacks.length && !bot.interrupt_code) {
                const freeSlots = typeof bot.inventory?.emptySlotCount === 'function'
                    ? bot.inventory.emptySlotCount()
                    : 4;
                if (freeSlots <= 0) break;
                const batchSize = Math.max(1, Math.min(4, freeSlots));
                const batch = stacks.slice(offset, offset + batchSize);
                offset += batchSize;

                // Забираем из src
                if (bot.entity.position.distanceTo(src.primary.position) > 3.5) {
                    await walkToNear(bot, src.primary.position, 2.2, 7000);
                }
                const srcCont = await withTimeout(Promise.resolve(bot.openContainer?.(src.primary)), 4000, () => null);
                if (!srcCont) break;
                const pulled = [];
                try {
                    for (const st of batch) {
                        try {
                            await srcCont.withdraw(st.type, null, st.count);
                            pulled.push(st);
                        } catch {
                            // ignore
                        }
                    }
                    snapshotContainerToWorldMemory(bot, src.primary, srcCont);
                } finally {
                    await srcCont.close?.();
                }

                if (pulled.length === 0) continue;

                // Кладём в dest
                if (bot.entity.position.distanceTo(dest.primary.position) > 3.5) {
                    await walkToNear(bot, dest.primary.position, 2.2, 7000);
                }
                const dstCont = await withTimeout(Promise.resolve(bot.openContainer?.(dest.primary)), 4000, () => null);
                if (!dstCont) {
                    if (bot.entity.position.distanceTo(src.primary.position) > 3.5) {
                        await walkToNear(bot, src.primary.position, 2.2, 7000);
                    }
                    const rbCont = await withTimeout(Promise.resolve(bot.openContainer?.(src.primary)), 3000, () => null);
                    if (rbCont) {
                        for (const st of pulled) {
                            try { await rbCont.deposit?.(st.type, null, st.count); } catch { /* ignore */ }
                        }
                        await rbCont.close?.();
                    }
                    break;
                }
                const unplaced = [];
                try {
                    for (const st of pulled) {
                        try {
                            await dstCont.deposit(st.type, null, st.count);
                            movedStacks++;
                        } catch {
                            unplaced.push(st);
                        }
                    }
                    snapshotContainerToWorldMemory(bot, dest.primary, dstCont);
                } finally {
                    await dstCont.close?.();
                }
                if (unplaced.length > 0) {
                    if (bot.entity.position.distanceTo(src.primary.position) > 3.5) {
                        await walkToNear(bot, src.primary.position, 2.2, 7000);
                    }
                    const rbCont = await withTimeout(Promise.resolve(bot.openContainer?.(src.primary)), 3000, () => null);
                    if (rbCont) {
                        for (const st of unplaced) {
                            try { await rbCont.deposit?.(st.type, null, st.count); } catch { /* ignore */ }
                        }
                        await rbCont.close?.();
                    }
                    break;
                }
            }
        }
    }

    const emptyNote = emptyCount > 0
        ? ` Заметил: из ${logicalChests.length} сундуков вещи есть только в ${scanned.length} (остальные ${emptyCount} пусты) — пересортировал только их.`
        : '';
    return makeSkillResult({
        ok: true,
        code: SKILL_CODES.OK,
        logicalCount: logicalChests.length,
        nonEmptyCount: scanned.length,
        emptyCount,
        skippedBlocked,
        skippedUnsafe,
        movedStacks,
        internalMoves,
        message: `Рассортировал базу: проверено ${logicalChests.length} сундуков (с вещами: ${scanned.length}, пропущено заблокированных: ${skippedBlocked}, спецсундуков: ${skippedUnsafe}), перенесено стаков: ${movedStacks}.${emptyNote}`,
    });
}

const RAW_FOOD_SMELT = new Set([
    'beef', 'porkchop', 'chicken', 'mutton', 'cod', 'salmon', 'potato', 'kelp', 'rabbit',
]);
const FURNACE_ONLY_SMELT = new Set([
    'cobblestone', 'cobbled_deepslate', 'stone', 'sand', 'red_sand', 'clay_ball', 'netherrack', 'wet_sponge',
]);

export function classifySmeltableItem(name) {
    if (!name) return null;
    if (/^(?:raw_iron|raw_gold|raw_copper|ancient_debris)$|_ore$/.test(name)) return 'ore';
    if (RAW_FOOD_SMELT.has(name)) return 'food';
    if (FURNACE_ONLY_SMELT.has(name) || /_(?:log|wood)$/.test(name)) return 'general';
    return null;
}

/**
 * Параллельная умная загрузка печек: руды -> blast_furnace/furnace, еда -> smoker/furnace, камень/песок -> только furnace.
 * Перед загрузкой топлива забирает застрявшее пустое bucket из slot 1; на остаток 1-2 шт. кладёт палки/доски.
 */
export async function loadFurnacesSmart(bot, radius = 20) {
    const positions = typeof bot.findBlocks === 'function'
        ? bot.findBlocks({
            matching: (blk) => blk?.name === 'blast_furnace' || blk?.name === 'smoker' || blk?.name === 'furnace',
            maxDistance: radius,
            count: 16,
        })
        : [];
    const stations = positions.map(p => bot.blockAt?.(p)).filter(Boolean);
    if (stations.length === 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: 'Рядом нет печек, плавилен или коптилен (в радиусе 20 бл.).',
        });
    }

    const items = bot.inventory?.items?.() || [];
    const smeltables = items
        .map(it => ({ item: it, kind: classifySmeltableItem(it.name) }))
        .filter(x => x.kind !== null);
    if (smeltables.length === 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'В инвентаре нет руды, сырой еды или камня/песка для загрузки в печки.',
        });
    }

    const pickStationForKind = (kind, usedKeys) => {
        const order = kind === 'ore'
            ? ['blast_furnace', 'furnace']
            : (kind === 'food' ? ['smoker', 'furnace'] : ['furnace']);
        for (const typeName of order) {
            const free = stations.find(s => s.name === typeName && !usedKeys.has(`${s.position.x},${s.position.y},${s.position.z}`));
            if (free) return free;
        }
        for (const typeName of order) {
            const any = stations.find(s => s.name === typeName);
            if (any) return any;
        }
        return null;
    };

    const usedKeys = new Set();
    let loadedCount = 0;
    let bucketsRemoved = 0;
    const routes = [];

    for (const entry of smeltables) {
        if (bot.interrupt_code) break;
        const stBlk = pickStationForKind(entry.kind, usedKeys);
        if (!stBlk) continue;
        usedKeys.add(`${stBlk.position.x},${stBlk.position.y},${stBlk.position.z}`);

        if (bot.entity.position.distanceTo(stBlk.position) > 3.2) {
            await walkToNear(bot, stBlk.position, 2.2, 7000);
        }

        const opener = typeof bot.openFurnace === 'function'
            ? () => bot.openFurnace(stBlk)
            : () => bot.openBlock?.(stBlk);
        const furn = await withTimeout(Promise.resolve(opener()), 4000, () => null);
        if (!furn) continue;

        try {
            // 1. Убираем застрявшее пустое ведро из slot 1 перед загрузкой топлива
            const curFuel = typeof furn.fuelItem === 'function' ? furn.fuelItem() : furn.slots?.[1];
            if (curFuel?.name === 'bucket') {
                if (typeof furn.takeFuel === 'function') {
                    await furn.takeFuel();
                } else if (typeof bot.clickWindow === 'function') {
                    await bot.clickWindow(1, 0, 1);
                }
                bucketsRemoved++;
            }

            // 2. Загружаем сырьё
            const qty = entry.item.count || 1;
            try {
                if (typeof furn.putInput === 'function') {
                    await furn.putInput(entry.item.type, null, qty);
                } else if (typeof furn.deposit === 'function') {
                    await furn.deposit(entry.item.type, null, qty, 0);
                }
            } catch {
                continue;
            }

            // 3. Подбираем топливо: на остаток 1-2 шт. — палки/доски, иначе пачками по 8 под уголь
            const curInv = bot.inventory?.items?.() || [];
            let fuelItem = null;
            let fuelQty = 1;
            if (qty <= 2) {
                const smallFuel = curInv.find(i => i.name === 'stick' || i.name?.endsWith('_planks'));
                if (smallFuel) {
                    fuelItem = smallFuel;
                    fuelQty = Math.min(smallFuel.count || 1, smallFuel.name === 'stick' ? qty * 2 : qty);
                }
            }
            if (!fuelItem) {
                const coal = curInv.find(i => i.name === 'coal' || i.name === 'charcoal');
                if (coal) {
                    fuelItem = coal;
                    fuelQty = Math.min(coal.count || 1, Math.max(1, Math.ceil(qty / 8)));
                } else {
                    const fallback = pickBestSmeltingFuel(bot);
                    if (fallback) {
                        fuelItem = fallback;
                        fuelQty = Math.min(fallback.count || 1, Math.max(1, Math.ceil(qty / 2)));
                    }
                }
            }
            if (fuelItem) {
                const fuelType = fuelItem.type ?? curInv.find(i => i.name === fuelItem.name)?.type ?? bot.registry?.itemsByName?.[fuelItem.name]?.id;
                if (fuelType != null) {
                    try {
                        if (typeof furn.putFuel === 'function') {
                            await furn.putFuel(fuelType, null, fuelQty);
                        } else if (typeof furn.deposit === 'function') {
                            await furn.deposit(fuelType, null, fuelQty, 1);
                        }
                    } catch {
                        // ignore fuel slot busy error
                    }
                }
            }

            loadedCount += qty;
            routes.push({ item: entry.item.name, station: stBlk.name, qty, fuel: fuelItem?.name || null });
        } finally {
            await furn.close?.();
        }
    }

    return makeSkillResult({
        ok: loadedCount > 0,
        code: loadedCount > 0 ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        loadedCount,
        bucketsRemoved,
        routes,
        message: loadedCount > 0
            ? `Загрузил печки (${loadedCount} шт., ведер из слота топлива убрано: ${bucketsRemoved}).`
            : 'Не удалось загрузить ни одну печь (возможно, нет подходящего типа печи).',
    });
}
