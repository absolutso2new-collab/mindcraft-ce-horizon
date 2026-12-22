// Мобильный Шалкер-рюкзак 1.21.6 / 26.3:
// - распознаёт и неокрашенный shulker_box, и все *_shulker_box
// - ставит строго на верхнюю грань твёрдого пола (facing=up) с проверкой воздуха на Y+1 и без лавы/огня/кактуса/бездны в радиусе 2 бл.
// - запрет шалкера в шалкере, флаг transient: true (НЕ записывается в WorldMemory.containers)
// - гарантированный возврат шалкера киркой в finally + подтверждение invDelta / pickupItems(4)

import Vec3 from 'vec3';
import { SKILL_CODES, makeSkillResult, withTimeout } from '../skill_result.js';
import { ruLabel, matchesFamily } from '../mc_ru_dict.js';
import { isProtectedUtilityItem } from './storage_skills.js';
import { equipBestToolForBlock, pickupItems } from '../horizon_skills.js';

const SHULKER_HAZARDS = new Set(['lava', 'flowing_lava', 'fire', 'soul_fire', 'cactus']);

export function isShulkerBoxName(name) {
    if (!name) return false;
    const s = String(name);
    return s === 'shulker_box' || s.endsWith('_shulker_box');
}

function isAir(blk) {
    return !blk || blk.name === 'air' || blk.name === 'cave_air' || blk.name === 'void_air';
}

function hasHazardOrVoidNear(bot, pos) {
    if (typeof bot.blockAt !== 'function') return false;
    for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
            for (let dy = -1; dy <= 1; dy++) {
                const b = bot.blockAt(new Vec3(pos.x + dx, pos.y + dy, pos.z + dz));
                if (b?.name && SHULKER_HAZARDS.has(b.name)) return true;
            }
            // Проверка края бездны (в радиусе 1 бл. нет провала в пустоту до Y - 4)
            if (Math.abs(dx) <= 1 && Math.abs(dz) <= 1) {
                let hasAnySolid = false;
                for (let drop = 1; drop <= 4; drop++) {
                    const sub = bot.blockAt(new Vec3(pos.x + dx, pos.y - drop, pos.z + dz));
                    if (sub && sub.boundingBox === 'block') {
                        hasAnySolid = true;
                        break;
                    }
                }
                if (!hasAnySolid) return true;
            }
        }
    }
    return false;
}

/**
 * Поиск безопасной клетки для установки шалкера с открываемой крышкой (Y+1 === air).
 */
export function findSafeShulkerPlacement(bot) {
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return null;
    const origin = bot.entity.position.floored();
    const offsets = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]];
    let blockedRoofCount = 0;

    for (const [dx, dz] of offsets) {
        const placePos = new Vec3(origin.x + dx, origin.y, origin.z + dz);
        const floorBlk = bot.blockAt(placePos.offset(0, -1, 0));
        const targetBlk = bot.blockAt(placePos);
        const aboveBlk = bot.blockAt(placePos.offset(0, 1, 0));

        if (!floorBlk || floorBlk.boundingBox !== 'block') continue;
        if (!isAir(targetBlk)) continue;
        if (!isAir(aboveBlk)) {
            blockedRoofCount++;
            continue;
        }
        if (hasHazardOrVoidNear(bot, placePos)) continue;
        return { floorBlk, placePos, face: new Vec3(0, 1, 0) };
    }
    return { blockedRoof: blockedRoofCount > 0 };
}

function countShulkersInInventory(bot) {
    return (bot.inventory?.items?.() || [])
        .filter(i => isShulkerBoxName(i.name))
        .reduce((s, i) => s + (i.count || 1), 0);
}

/**
 * Работа с мобильным шалкер-рюкзаком: mode = 'deposit' | 'withdraw' | 'place'.
 */
export async function useShulkerBackpackSmart(bot, mode = 'deposit', itemFilter = null) {
    const items = bot.inventory?.items?.() || [];
    const shulkerItem = items.find(i => isShulkerBoxName(i.name));
    if (!shulkerItem) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'В инвентаре нет шалкерового ящика (shulker_box).',
        });
    }

    const spot = findSafeShulkerPlacement(bot);
    if (!spot || !spot.placePos) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.UNSAFE,
            roofBlocked: Boolean(spot?.blockedRoof),
            message: spot?.blockedRoof
                ? 'Не могу поставить шалкер: сверху на Y+1 нет свободного воздуха (крышка не откроется!).'
                : 'Нет безопасного ровного места для установки шалкера (рядом лава, огонь, кактус или обрыв).',
        });
    }

    const shulkerCountBefore = countShulkersInInventory(bot);
    let placedPos = null;
    let movedCount = 0;
    let skippedShulkers = 0;
    let pickedUpBack = false;
    let container = null;

    try {
        await bot.equip?.(shulkerItem, 'hand');
        await bot.placeBlock?.(spot.floorBlk, spot.face);
        placedPos = spot.placePos.clone();
        // Помечаем как временный (transient: true) — НИКОГДА не записываем в WorldMemory.containers!
        bot._horizonTransientShulkerPos = { pos: placedPos, transient: true };

        if (mode === 'place') {
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                transient: true,
                pos: placedPos,
                message: `Поставил ${ruLabel(shulkerItem.name)} на (${placedPos.x}, ${placedPos.y}, ${placedPos.z}).`,
            });
        }

        const placedBlk = bot.blockAt?.(placedPos) || { name: shulkerItem.name, position: placedPos };
        container = await withTimeout(Promise.resolve(bot.openContainer?.(placedBlk)), 4000, () => null);
        if (!container) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.TIMEOUT,
                transient: true,
                message: 'Не удалось открыть шалкеровый ящик (таймаут 4 с).',
            });
        }

        if (mode === 'deposit') {
            const curInv = bot.inventory?.items?.() || [];
            for (const stack of curInv) {
                if (bot.interrupt_code) break;
                // Жёсткий запрет шалкера в шалкере!
                if (isShulkerBoxName(stack.name)) {
                    skippedShulkers++;
                    continue;
                }
                if (isProtectedUtilityItem(stack.name)) continue;
                try {
                    await container.deposit(stack.type, null, stack.count);
                    movedCount += stack.count;
                } catch {
                    // ignore full shulker
                }
            }
        } else if (mode === 'withdraw') {
            const cItems = [...(container.containerItems?.() || [])];
            for (const stack of cItems) {
                if (bot.interrupt_code) break;
                // Оставляем минимум 1 свободный слот, чтобы гарантированно подобрать сам шалкер обратно!
                if (typeof bot.inventory?.emptySlotCount === 'function' && bot.inventory.emptySlotCount() <= 1) {
                    break;
                }
                const matches = !itemFilter || itemFilter === 'all' ||
                    stack.name === itemFilter || matchesFamily(itemFilter, stack.name);
                if (!matches) continue;
                try {
                    await container.withdraw(stack.type, null, stack.count);
                    movedCount += stack.count;
                } catch {
                    // ignore full inv
                }
            }
        }
    } finally {
        if (container) {
            try { await container.close?.(); } catch { /* ignore */ }
        }
        // Гарантированный возврат шалкера в инвентарь киркой (для deposit / withdraw)
        if (mode !== 'place' && placedPos) {
            try {
                const blk = bot.blockAt?.(placedPos);
                if (blk && isShulkerBoxName(blk.name)) {
                    await equipBestToolForBlock(bot, blk).catch(() => {});
                    await bot.dig?.(blk);
                }
                if (countShulkersInInventory(bot) < shulkerCountBefore) {
                    await new Promise(r => setTimeout(r, 120));
                    await pickupItems(bot, 'shulker_box', 4).catch(() => {});
                }
                pickedUpBack = countShulkersInInventory(bot) >= shulkerCountBefore;
            } catch {
                // ignore
            }
            bot._horizonTransientShulkerPos = null;
        }
    }

    if (mode !== 'place' && !pickedUpBack) {
        const pStr = placedPos ? `[${placedPos.x}, ${placedPos.y}, ${placedPos.z}]` : '';
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.PARTIAL,
            transient: true,
            movedCount,
            skippedShulkers,
            pickedUpBack: false,
            message: `Операция выполнена (${movedCount} шт.), но не удалось подобрать шалкер обратно ${pStr} — проверь инвентарь/координаты!`,
        });
    }

    return makeSkillResult({
        ok: true,
        code: SKILL_CODES.OK,
        transient: true,
        movedCount,
        skippedShulkers,
        pickedUpBack,
        message: mode === 'deposit'
            ? `Сложил в шалкер ${movedCount} шт. ресурсов и забрал шалкер обратно в инвентарь.`
            : `Достал из шалкера ${movedCount} шт. (${itemFilter ? ruLabel(itemFilter) : 'вещей'}) и забрал шалкер обратно.`,
    });
}
