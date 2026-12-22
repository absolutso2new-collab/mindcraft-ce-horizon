// Зельеварение 1.21.6 / 26.3: чтение potion_contents (Data Components + NBT), проверка fuel > 0,
// матрица совместимости модификаторов, наполнение glass_bottle из water/water_cauldron (level >= 1)
// и неблокирующий таймер 20.5 с.

import Vec3 from 'vec3';
import { SKILL_CODES, makeSkillResult, withTimeout } from '../skill_result.js';
import { walkToNear, pickupItems } from '../horizon_skills.js';

export const POTION_RECIPES = Object.freeze({
    fire_resistance: { reagent: 'magma_cream', labelRu: 'огнестойкости', allowRedstone: true, allowGlowstone: false },
    strength:        { reagent: 'blaze_powder', labelRu: 'силы', allowRedstone: true, allowGlowstone: true },
    healing:         { reagent: 'glistering_melon_slice', labelRu: 'лечения', allowRedstone: false, allowGlowstone: true },
    instant_health:  { reagent: 'glistering_melon_slice', labelRu: 'лечения', allowRedstone: false, allowGlowstone: true },
    night_vision:    { reagent: 'golden_carrot', labelRu: 'ночного зрения', allowRedstone: true, allowGlowstone: false },
    swiftness:       { reagent: 'sugar', labelRu: 'скорости', allowRedstone: true, allowGlowstone: true },
    regeneration:    { reagent: 'ghast_tear', labelRu: 'регенерации', allowRedstone: true, allowGlowstone: true },
    water_breathing: { reagent: 'pufferfish', labelRu: 'подводного дыхания', allowRedstone: true, allowGlowstone: false },
    invisibility:    { reagent: 'fermented_spider_eye', basePotion: 'night_vision', labelRu: 'невидимости', allowRedstone: true, allowGlowstone: false },
    slow_falling:    { reagent: 'phantom_membrane', labelRu: 'плавного падения', allowRedstone: true, allowGlowstone: false },
});

/**
 * Читает тип зелья через 1.20.5+/1.21.6 Data Components (potion_contents) с фоллбэком на NBT Potion.
 */
export function readPotionType(item) {
    if (!item) return null;
    let raw = null;
    const compMap = item.componentMap;
    if (compMap && typeof compMap.get === 'function') {
        const pc = compMap.get('potion_contents') || compMap.get('minecraft:potion_contents');
        raw = pc?.potion ?? pc?.data?.potion ?? pc?.value?.potion ?? (typeof pc === 'string' ? pc : null);
    }
    if (!raw && item.components) {
        if (Array.isArray(item.components)) {
            const pc = item.components.find(c => c?.type === 'potion_contents' || c?.name === 'potion_contents' || c?.type === 'minecraft:potion_contents');
            raw = pc?.data?.potion ?? pc?.potion ?? pc?.value?.potion ?? null;
        } else if (typeof item.components === 'object') {
            const pc = item.components.potion_contents || item.components['minecraft:potion_contents'];
            raw = pc?.potion ?? pc?.data?.potion ?? pc?.value?.potion ?? (typeof pc === 'string' ? pc : null);
        }
    }
    if (!raw && item.nbt?.value?.Potion?.value) {
        raw = item.nbt.value.Potion.value;
    }
    if (!raw && item.potionType) {
        raw = item.potionType;
    }
    if (!raw) return null;
    return String(raw).replace(/^minecraft:/, '');
}

/**
 * Матрица совместимости модификаторов (redstone / glowstone_dust / gunpowder).
 */
export function isModifierCompatible(potionType, modifier) {
    if (!modifier) return { ok: true };
    const cleanBase = String(potionType || '').replace(/^(?:long_|strong_)/, '');
    const spec = POTION_RECIPES[cleanBase];

    if (modifier === 'glowstone_dust') {
        if (String(potionType || '').startsWith('long_')) {
            return { ok: false, reason: 'Нельзя усилить светопылью уже продлённое зелье.' };
        }
        if (spec && !spec.allowGlowstone) {
            return { ok: false, reason: `Зелье «${spec.labelRu}» несовместимо со светопылью (glowstone_dust).` };
        }
        if (['fire_resistance', 'night_vision', 'invisibility', 'water_breathing', 'slow_falling', 'weakness'].includes(cleanBase)) {
            return { ok: false, reason: `Зелье ${cleanBase} нельзя усилить светопылью.` };
        }
    }
    if (modifier === 'redstone') {
        if (String(potionType || '').startsWith('strong_')) {
            return { ok: false, reason: 'Нельзя продлить редстоуном уже усиленное зелье.' };
        }
        if (spec && !spec.allowRedstone) {
            return { ok: false, reason: `Мгновенное зелье «${spec.labelRu}» несовместимо с редстоуном.` };
        }
        if (['healing', 'instant_health', 'harming', 'instant_damage'].includes(cleanBase)) {
            return { ok: false, reason: `Мгновенное зелье ${cleanBase} нельзя продлить редстоуном.` };
        }
    }
    return { ok: true };
}

/**
 * Наполнение пустых glass_bottle из открытой water или water_cauldron с level >= 1 (не путать с пустым cauldron!).
 */
export async function fillGlassBottlesSmart(bot, needed = 3) {
    const emptyBottle = (bot.inventory?.items?.() || []).find(i => i.name === 'glass_bottle');
    if (!emptyBottle) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.MISSING_ITEM, filled: 0, message: 'Нет пустых стеклянных бутылок (glass_bottle).' });
    }

    const want = Math.min(needed, emptyBottle.count || 1);
    let filled = 0;

    // 1. Сначала ищем water_cauldron с level >= 1 (строго игнорируя пустой cauldron!)
    let sourceBlk = null;
    let isCauldron = false;
    if (typeof bot.findBlocks === 'function') {
        const cauldronPositions = bot.findBlocks({
            matching: (blk) => blk?.name === 'water_cauldron',
            maxDistance: 16,
            count: 8,
        });
        for (const cp of cauldronPositions) {
            const full = bot.blockAt?.(cp);
            if (!full || full.name !== 'water_cauldron') continue;
            const props = typeof full.getProperties === 'function' ? full.getProperties() : (full._properties || {});
            const lvl = Number(props.level ?? full.metadata ?? 0);
            if (lvl >= 1) {
                sourceBlk = full;
                isCauldron = true;
                break;
            }
        }
    }
    if (!sourceBlk && typeof bot.findBlock === 'function') {
        sourceBlk = bot.findBlock({
            matching: (blk) => blk?.name === 'water',
            maxDistance: 16,
        });
    }

    if (!sourceBlk) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            filled: 0,
            message: 'Рядом нет открытой воды или наполненного котла (water_cauldron level >= 1).',
        });
    }

    if (bot.entity.position.distanceTo(sourceBlk.position) > 3.2) {
        await walkToNear(bot, sourceBlk.position, 2.2, 6000);
    }

    try {
        await bot.equip?.(emptyBottle, 'hand');
        await bot.lookAt?.(sourceBlk.position.offset(0.5, 0.5, 0.5), true);
        for (let i = 0; i < want; i++) {
            if (isCauldron) {
                const cur = bot.blockAt?.(sourceBlk.position);
                const props = typeof cur?.getProperties === 'function' ? cur.getProperties() : (cur?._properties || {});
                if (cur && (cur.name !== 'water_cauldron' || Number(props.level ?? cur.metadata ?? 1) < 1)) break;
                await bot.activateBlock?.(sourceBlk, new Vec3(0, 1, 0));
                filled++;
            } else {
                bot.activateItem?.();
                filled++;
            }
            await new Promise(r => setTimeout(r, 40));
        }
    } catch {
        // ignore
    }

    return makeSkillResult({
        ok: filled > 0,
        code: filled > 0 ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        filled,
        usedCauldron: isCauldron,
        message: filled > 0
            ? `Набрал воду в бутылочки (${filled} шт. из ${isCauldron ? 'котла' : 'водоёма'}).`
            : 'Не удалось наполнить бутылочки водой.',
    });
}

async function putBrewSlot(bot, win, item, slotIdx, count = 1) {
    if (!win || !item) return false;
    if (typeof win.putSlot === 'function') {
        await win.putSlot(slotIdx, item, count);
        return true;
    }
    if (item.slot != null && typeof bot.clickWindow === 'function') {
        const winSlot = (typeof win?.inventoryStart === 'number')
            ? win.inventoryStart + (item.slot - 9)
            : item.slot;
        await bot.clickWindow(winSlot, 0, 0);
        await bot.clickWindow(slotIdx, count === 1 ? 1 : 0, 0);
        if (win?.selectedItem) {
            await bot.clickWindow(winSlot, 0, 0);
        }
        return true;
    }
    return false;
}

/**
 * Варка зелья на brewing_stand (5 слотов: 0..2 бутылки, 3 ингредиент, 4 blaze_powder).
 * Неблокирующий таймер 20.5 с (сохраняет bot._horizonBrewingJob вместо 20-сек while-цикла).
 */
export async function brewPotionSmart(bot, potionType = 'fire_resistance', opts = {}) {
    const cleanTarget = String(potionType || 'fire_resistance').replace(/^minecraft:/, '');
    const modifier = opts.modifier || (opts.splash ? 'gunpowder' : (opts.extend ? 'redstone' : (opts.boost ? 'glowstone_dust' : null)));

    // 1. Проверка совместимости модификатора ДО открытия стойки
    if (modifier) {
        const compat = isModifierCompatible(cleanTarget, modifier);
        if (!compat.ok) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.INVALID_ARGS,
                incompatibleModifier: true,
                message: compat.reason,
            });
        }
    }

    const recipe = POTION_RECIPES[cleanTarget];
    if (!recipe && !modifier) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.INVALID_ARGS,
            message: `Неизвестный рецепт зелья: ${cleanTarget}.`,
        });
    }

    const standBlk = typeof bot.findBlock === 'function'
        ? bot.findBlock({ matching: (b) => b?.name === 'brewing_stand', maxDistance: 24 })
        : null;
    if (!standBlk) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: 'Рядом нет зельеварки / варочной стойки (в радиусе 24 бл.).',
        });
    }

    // 2. Проверяем наличие бутылок (если только пустые glass_bottle — наполняем)
    let inv = bot.inventory?.items?.() || [];
    let bottles = inv.filter(i => i.name === 'potion' || i.name === 'splash_potion');
    if (bottles.length === 0 && inv.some(i => i.name === 'glass_bottle')) {
        await fillGlassBottlesSmart(bot, 3);
        inv = bot.inventory?.items?.() || [];
        bottles = inv.filter(i => i.name === 'potion' || i.name === 'splash_potion');
    }

    if (bot.entity.position.distanceTo(standBlk.position) > 3.0) {
        await walkToNear(bot, standBlk.position, 2.2, 8000);
    }

    const win = await withTimeout(Promise.resolve(bot.openBlock?.(standBlk)), 4000, () => null);
    if (!win) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.TIMEOUT,
            message: 'Не удалось открыть варочную стойку (таймаут 4 с).',
        });
    }

    let fuelRefilled = false;
    let ingredientLoaded = null;
    let preservedForeignSlots = 0;

    try {
        // 3. Проверка внутреннего счётчика топлива fuel > 0 до дозаправки blaze_powder (включая craft_window_property)
        let trackedFuel = Number(win.fuel ?? win.properties?.fuel ?? NaN);
        if (!Number.isFinite(trackedFuel) && typeof bot._client?.once === 'function') {
            trackedFuel = Number(bot._horizonBrewFuelByWinId?.get?.(win.id) ?? 0);
        }
        const currentFuel = Number.isFinite(trackedFuel) ? trackedFuel : 0;
        if (currentFuel <= 0 && !win.slots?.[4]) {
            const blaze = inv.find(i => i.name === 'blaze_powder');
            if (!blaze) {
                return makeSkillResult({
                    ok: false,
                    code: SKILL_CODES.MISSING_FUEL,
                    message: 'В зельеварке закончилось топливо (fuel = 0), а в инвентаре нет огненного порошка (blaze_powder).',
                });
            }
            await putBrewSlot(bot, win, blaze, 4, 1);
            fuelRefilled = true;
        }

        // 4. Определяем свободные слоты 0..2, НЕ перезаписывая чужие готовые зелья другого типа!
        const allowedBottleTypes = new Set(['water', 'awkward', cleanTarget]);
        if (recipe?.basePotion) allowedBottleTypes.add(recipe.basePotion);
        const targetSlots = [];
        let stage = 'water'; // water -> awkward -> base -> modified

        for (const idx of [0, 1, 2]) {
            const existing = win.slots?.[idx];
            if (existing) {
                const pType = readPotionType(existing);
                if (pType && !allowedBottleTypes.has(pType)) {
                    preservedForeignSlots++;
                    continue;
                }
                targetSlots.push({ idx, type: pType || 'water', alreadyIn: true });
            } else {
                targetSlots.push({ idx, type: null, alreadyIn: false });
            }
        }

        if (targetSlots.length === 0) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.BLOCKED,
                preservedForeignSlots,
                message: 'Все 3 слота зельеварки заняты готовыми зельями другого типа — не перезаписываю их.',
            });
        }

        // Заполняем пустые слоты подходящими бутылками из инвентаря
        let bottleCursor = 0;
        for (const slotInfo of targetSlots) {
            if (slotInfo.alreadyIn) continue;
            while (bottleCursor < bottles.length) {
                const cand = bottles[bottleCursor++];
                const pType = readPotionType(cand) || 'water';
                if (allowedBottleTypes.has(pType)) {
                    await putBrewSlot(bot, win, cand, slotInfo.idx, 1);
                    slotInfo.type = pType;
                    slotInfo.alreadyIn = true;
                    break;
                }
            }
        }

        const loadedTypes = targetSlots.filter(s => s.alreadyIn).map(s => s.type);
        if (loadedTypes.length === 0) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.MISSING_ITEM,
                message: 'Нет подходящих бутылок (с водой, неловкого или базового зелья) для варки.',
            });
        }

        // 5. Выбираем следующий ингредиент для slot 3
        if (loadedTypes.every(t => t === cleanTarget) && !modifier) {
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                stage: 'ready',
                preservedForeignSlots,
                fuelRefilled,
                message: `Зелье (${cleanTarget}) уже готово в зельеварке.`,
            });
        }
        if (loadedTypes.every(t => t === cleanTarget) && modifier) {
            stage = 'modify';
            ingredientLoaded = modifier;
        } else if (recipe?.basePotion && loadedTypes.every(t => t === recipe.basePotion)) {
            stage = 'reagent';
            ingredientLoaded = recipe.reagent;
        } else if (loadedTypes.every(t => t === 'awkward') && recipe) {
            stage = 'reagent';
            ingredientLoaded = recipe.basePotion ? (POTION_RECIPES[recipe.basePotion]?.reagent || recipe.reagent) : recipe.reagent;
        } else {
            stage = 'nether_wart';
            ingredientLoaded = 'nether_wart';
        }

        const ingItem = (bot.inventory?.items?.() || []).find(i => i.name === ingredientLoaded);
        if (!ingItem) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.MISSING_ITEM,
                message: `Не хватает ингредиента для шага варки: ${ingredientLoaded}.`,
            });
        }

        await putBrewSlot(bot, win, ingItem, 3, 1);

        // 6. Неблокирующий таймер 20.5 с
        const now = Date.now();
        const readyAt = now + 20_500;
        bot._horizonBrewingJob = {
            standPos: standBlk.position.clone ? standBlk.position.clone() : { ...standBlk.position },
            targetPotion: cleanTarget,
            modifier,
            stage,
            ingredientLoaded,
            startedAt: now,
            readyAt,
        };

        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            nonBlocking: true,
            readyAt,
            fuelRefilled,
            preservedForeignSlots,
            ingredientLoaded,
            message: `Загрузил зельеварку (${ingredientLoaded}${fuelRefilled ? ' + топливо' : ''}). Таймер варки 20.5 с запущен в фоне — я свободен для защиты и вернусь по готовности!`,
        });
    } finally {
        try { await win.close?.(); } catch { /* ignore */ }
        await pickupItems(bot, null, 3).catch(() => {});
    }
}

/**
 * Проверка готовности неблокирующего таймера варки.
 */
export function checkPendingBrewingJob(bot, now = Date.now()) {
    const job = bot?._horizonBrewingJob;
    if (!job) return { ready: false, job: null };
    return { ready: now >= job.readyAt, job, remainingMs: Math.max(0, job.readyAt - now) };
}
