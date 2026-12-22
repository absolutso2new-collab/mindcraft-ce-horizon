// Кузница 26.3: кузнечный стол (4 слота), наковальня (3 стадии без combine()) и стол зачарований.
// Единое правило: подход <= 3.0 бл., withTimeout(open, 4000), возврат неиспользованных вещей в finally + pickupItems(3).

import { SKILL_CODES, makeSkillResult, withTimeout } from '../skill_result.js';
import { ruLabel, matchesFamily } from '../mc_ru_dict.js';
import { walkToNear, pickupItems, getItemDurabilityInfo } from '../horizon_skills.js';
import { hasMendingEnchant } from './endgame_combat.js';
import { runServerSlashCommand } from '../server_commands.js';

const SMITHING_PRIORITY = [
    'diamond_sword',
    'diamond_pickaxe',
    'diamond_chestplate',
    'diamond_leggings',
    'diamond_helmet',
    'diamond_boots',
    'diamond_axe',
    'diamond_shovel',
    'diamond_hoe',
];

function findStationBlock(bot, names, maxDistance = 24) {
    const nameSet = new Set(Array.isArray(names) ? names : [names]);
    if (typeof bot?.findBlock !== 'function') return null;
    return bot.findBlock({
        matching: (blk) => Boolean(blk?.name && nameSet.has(blk.name)),
        maxDistance,
    });
}

async function moveItemToStationSlot(bot, win, item, destSlot, count = null) {
    if (!win || !item) return false;
    if (typeof win.putSlot === 'function') {
        await win.putSlot(destSlot, item, count ?? item.count);
        return true;
    }
    const rawSlot = item.slot;
    const winSlot = (rawSlot != null && typeof win?.inventoryStart === 'number')
        ? win.inventoryStart + (rawSlot - 9)
        : rawSlot;
    if (winSlot != null && count === 1 && typeof bot.clickWindow === 'function') {
        await bot.clickWindow(winSlot, 0, 0);
        await bot.clickWindow(destSlot, 1, 0);
        if (win?.selectedItem) {
            await bot.clickWindow(winSlot, 0, 0);
        }
        return true;
    }
    if (winSlot != null && typeof bot.moveSlotItem === 'function') {
        await bot.moveSlotItem(winSlot, destSlot);
        return true;
    }
    if (winSlot != null && typeof bot.clickWindow === 'function') {
        await bot.clickWindow(winSlot, 0, 0);
        await bot.clickWindow(destSlot, 0, 0);
        if (win?.selectedItem) {
            await bot.clickWindow(winSlot, 0, 0);
        }
        return true;
    }
    return false;
}

async function takeFromStationSlot(bot, win, srcSlot) {
    if (!win) return null;
    const item = win.slots?.[srcSlot] || null;
    if (!item) return null;
    if (typeof win.takeSlot === 'function') {
        await win.takeSlot(srcSlot);
        return item;
    }
    if (typeof bot.clickWindow === 'function') {
        await bot.clickWindow(srcSlot, 0, 1); // shift-click в инвентарь
        return item;
    }
    if (typeof win.withdraw === 'function' && item.type != null) {
        await win.withdraw(item.type, null, item.count);
        return item;
    }
    return item;
}

async function returnLeftoversFromSlots(bot, win, slotIndices) {
    if (!win) return;
    for (const idx of slotIndices) {
        const st = win.slots?.[idx];
        if (!st) continue;
        try {
            if (typeof win.returnSlot === 'function') {
                await win.returnSlot(idx);
            } else if (typeof bot.clickWindow === 'function') {
                await bot.clickWindow(idx, 0, 1);
            } else if (typeof win.withdraw === 'function' && st.type != null) {
                await win.withdraw(st.type, null, st.count);
            }
        } catch {
            // ignore
        }
    }
}

function isItemEnchanted(item) {
    if (!item) return false;
    if (Array.isArray(item.enchants) && item.enchants.length > 0) return true;
    if (item.nbt?.value?.Enchantments?.value?.value?.length > 0) return true;
    const comp = item.componentMap || item.components;
    if (comp) {
        const ench = comp instanceof Map ? comp.get('enchantments') : comp.enchantments;
        if (ench && typeof ench === 'object') {
            const levels = ench.levels || ench.data?.levels || ench;
            if (levels && Object.keys(levels).length > 0) return true;
        }
    }
    return false;
}

function getRepairMaterialForItem(itemName) {
    if (!itemName) return null;
    if (itemName.startsWith('netherite_')) return 'netherite_ingot';
    if (itemName.startsWith('diamond_')) return 'diamond';
    if (itemName.startsWith('iron_')) return 'iron_ingot';
    if (itemName.startsWith('golden_')) return 'gold_ingot';
    if (itemName.startsWith('stone_')) return 'cobblestone';
    if (itemName.startsWith('wooden_') || itemName === 'shield') return '_planks';
    if (itemName === 'elytra') return 'phantom_membrane';
    if (itemName.startsWith('leather_')) return 'leather';
    return null;
}

/**
 * 1. Кузнечный стол 1.20+/26.3 (4 слота: 0=шаблон, 1=алмазный предмет, 2=незеритовый слиток, 3=результат).
 * Защита последнего шаблона (count === 1) + строгий приоритет улучшений.
 */
export async function smithNetheriteSmart(bot, targetFilter = null, opts = {}) {
    const tableBlk = findStationBlock(bot, 'smithing_table', 24);
    if (!tableBlk) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: 'Рядом нет кузнечного стола (в радиусе 24 бл.).',
        });
    }

    const items = bot.inventory?.items?.() || [];
    const templates = items.filter(i => i.name === 'netherite_upgrade_smithing_template');
    const templateCount = templates.reduce((s, i) => s + (i.count || 1), 0);
    if (templateCount <= 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'Нет шаблона незеритового улучшения (netherite_upgrade_smithing_template).',
        });
    }

    // Защита последнего шаблона
    if (templateCount === 1 && !opts.forceLastTemplate) {
        const diamonds = items.filter(i => i.name === 'diamond').reduce((s, i) => s + (i.count || 1), 0);
        const netherrack = items.filter(i => i.name === 'netherrack').reduce((s, i) => s + (i.count || 1), 0);
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.UNSAFE,
            lastTemplateProtected: true,
            canDuplicate: diamonds >= 7 && netherrack >= 1,
            message: diamonds >= 7 && netherrack >= 1
                ? 'Остался последний шаблон незеритового улучшения (1 шт.)! Сначала скопируй его (у меня есть 7 алмазов и незерак), чтобы не потерять навсегда.'
                : 'Остался последний шаблон незеритового улучшения (1 шт.)! Не трачу его без запаса (нужно 7 алмазов и незерак для копирования).',
        });
    }

    const ingots = items.filter(i => i.name === 'netherite_ingot');
    const ingotCount = ingots.reduce((s, i) => s + (i.count || 1), 0);
    if (ingotCount <= 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'Нет незеритового слитка (netherite_ingot) для улучшения.',
        });
    }

    // Выбираем алмазные предметы по приоритету: меч/кирка -> нагрудник -> поножи -> шлем -> ботинки
    const diamondGear = items
        .filter(i => i.name?.startsWith('diamond_') && SMITHING_PRIORITY.includes(i.name))
        .filter(i => !targetFilter || targetFilter === 'all' || targetFilter === 'armor'
            ? (targetFilter === 'armor' ? /_(helmet|chestplate|leggings|boots)$/.test(i.name) : true)
            : (i.name === targetFilter || matchesFamily(targetFilter, i.name)))
        .sort((a, b) => SMITHING_PRIORITY.indexOf(a.name) - SMITHING_PRIORITY.indexOf(b.name));

    if (diamondGear.length === 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'В инвентаре нет подходящего алмазного снаряжения для улучшения до незерита.',
        });
    }

    if (bot.entity.position.distanceTo(tableBlk.position) > 3.0) {
        await walkToNear(bot, tableBlk.position, 2.2, 8000);
    }

    const win = await withTimeout(
        Promise.resolve(bot.openBlock?.(tableBlk)),
        4000,
        () => null
    );
    if (!win) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.TIMEOUT,
            message: 'Не удалось открыть кузнечный стол (таймаут 4 с).',
        });
    }

    const upgraded = [];
    let availTemplates = opts.forceLastTemplate ? templateCount : Math.max(0, templateCount - 1);
    let availIngots = ingotCount;

    try {
        for (const gear of diamondGear) {
            if (bot.interrupt_code) break;
            if (availTemplates <= 0 || availIngots <= 0) break;

            const tplItem = (bot.inventory?.items?.() || []).find(i => i.name === 'netherite_upgrade_smithing_template');
            const ingItem = (bot.inventory?.items?.() || []).find(i => i.name === 'netherite_ingot');
            if (!tplItem || !ingItem) break;

            await moveItemToStationSlot(bot, win, tplItem, 0, 1);
            await moveItemToStationSlot(bot, win, gear, 1, 1);
            await moveItemToStationSlot(bot, win, ingItem, 2, 1);
            await new Promise(r => setTimeout(r, 80));

            const resultItem = win.slots?.[3];
            if (resultItem) {
                await takeFromStationSlot(bot, win, 3);
                upgraded.push(ruLabel(resultItem.name || gear.name.replace(/^diamond_/, 'netherite_')));
                availTemplates--;
                availIngots--;
            } else {
                await returnLeftoversFromSlots(bot, win, [0, 1, 2]);
            }
            if (targetFilter && targetFilter !== 'all' && targetFilter !== 'armor') break;
        }
    } finally {
        await returnLeftoversFromSlots(bot, win, [0, 1, 2]);
        try { await win.close?.(); } catch { /* ignore */ }
        await pickupItems(bot, null, 3).catch(() => {});
    }

    return makeSkillResult({
        ok: upgraded.length > 0,
        code: upgraded.length > 0 ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        count: upgraded.length,
        upgraded,
        message: upgraded.length > 0
            ? `Улучшил до незерита: ${upgraded.join(', ')}.`
            : 'Не удалось выполнить улучшение на кузнечном столе.',
    });
}

/**
 * 2. Наковальня (все 3 стадии: anvil, chipped_anvil, damaged_anvil; напрямую через слоты 0, 1 -> 2, без combine()).
 */
export async function repairAtAnvilSmart(bot, targetFilter = null) {
    const anvilBlk = findStationBlock(bot, ['anvil', 'chipped_anvil', 'damaged_anvil'], 24);
    if (!anvilBlk) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: 'Рядом нет наковальни (в радиусе 24 бл.).',
        });
    }

    const xpLevel = Number(bot.experience?.level ?? 0);
    if (xpLevel < 1) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'Нужен хотя бы 1 уровень опыта для починки на наковальне.',
        });
    }

    const items = bot.inventory?.items?.() || [];
    const candidates = items
        .map(item => ({ item, dur: getItemDurabilityInfo(item) }))
        .filter(x => x.dur && x.dur.used > 0)
        .filter(x => !targetFilter || x.item.name === targetFilter || matchesFamily(targetFilter, x.item.name))
        .sort((a, b) => a.dur.pct - b.dur.pct);

    if (candidates.length === 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: 'В инвентаре нет повреждённого снаряжения для починки.',
        });
    }

    const target = candidates[0].item;
    const matKey = getRepairMaterialForItem(target.name);
    const matItem = items.find(i =>
        i !== target && (
            (matKey && (matKey === '_planks' ? i.name?.endsWith('_planks') : i.name === matKey)) ||
            i.name === target.name
        )
    );
    if (!matItem) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: `Нет ремонтного материала (${matKey ? ruLabel(matKey) : ruLabel(target.name)}) для починки ${ruLabel(target.name)}.`,
        });
    }

    if (bot.entity.position.distanceTo(anvilBlk.position) > 3.0) {
        await walkToNear(bot, anvilBlk.position, 2.2, 8000);
    }

    const win = await withTimeout(
        Promise.resolve(bot.openBlock?.(anvilBlk)),
        4000,
        () => null
    );
    if (!win) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.TIMEOUT,
            message: 'Не удалось открыть наковальню (таймаут 4 с).',
        });
    }

    let repaired = false;
    let tooExpensive = false;
    try {
        await moveItemToStationSlot(bot, win, target, 0, 1);
        await moveItemToStationSlot(bot, win, matItem, 1, 1);
        await new Promise(r => setTimeout(r, 100));

        const outSlot = win.slots?.[2];
        if (!outSlot) {
            tooExpensive = true;
        } else {
            await takeFromStationSlot(bot, win, 2);
            repaired = true;
        }
    } finally {
        await returnLeftoversFromSlots(bot, win, [0, 1]);
        try { await win.close?.(); } catch { /* ignore */ }
        await pickupItems(bot, null, 3).catch(() => {});
    }

    if (tooExpensive) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.BLOCKED,
            tooExpensive: true,
            message: `Слишком дорого! Наковальня не позволяет починить ${ruLabel(target.name)} (лимит 40 уровней / Too Expensive).`,
        });
    }

    return makeSkillResult({
        ok: repaired,
        code: repaired ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        message: repaired
            ? `Починил ${ruLabel(target.name)} на наковальне!`
            : `Не удалось починить ${ruLabel(target.name)} на наковальне.`,
    });
}

/**
 * 3. Стол зачарований: проверка отсутствия чар, >= 3 лазурита, >= 1 уровня, выбор максимального слота 2 -> 1 -> 0.
 */
export async function enchantGearSmart(bot, targetFilter = null) {
    const enchBlk = findStationBlock(bot, 'enchanting_table', 24);
    if (!enchBlk) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: 'Рядом нет стола зачарований (в радиусе 24 бл.).',
        });
    }

    const xpLevel = Number(bot.experience?.level ?? 0);
    if (xpLevel < 1) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'Нужен хотя бы 1 уровень опыта для зачарования.',
        });
    }

    const items = bot.inventory?.items?.() || [];
    const lapisCount = items.filter(i => i.name === 'lapis_lazuli').reduce((s, i) => s + (i.count || 1), 0);
    if (lapisCount < 3) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: `Нужно минимум 3 лазурита для зачарования (сейчас ${lapisCount} шт.).`,
        });
    }

    const gear = items.find(i =>
        !isItemEnchanted(i) &&
        (targetFilter
            ? (i.name === targetFilter || matchesFamily(targetFilter, i.name))
            : /_(sword|pickaxe|axe|shovel|helmet|chestplate|leggings|boots)$|^bow$|^crossbow$|^trident$|^book$/.test(i.name || ''))
    );
    if (!gear) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'Нет подходящего незачарованного предмета для стола зачарований.',
        });
    }

    if (bot.entity.position.distanceTo(enchBlk.position) > 3.0) {
        await walkToNear(bot, enchBlk.position, 2.2, 8000);
    }

    const opener = typeof bot.openEnchantmentTable === 'function'
        ? () => bot.openEnchantmentTable(enchBlk)
        : () => bot.openBlock?.(enchBlk);
    const table = await withTimeout(Promise.resolve(opener()), 4000, () => null);
    if (!table) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.TIMEOUT,
            message: 'Не удалось открыть стол зачарований (таймаут 4 с).',
        });
    }

    let enchanted = false;
    let chosenSlot = -1;
    try {
        const lapisItem = items.find(i => i.name === 'lapis_lazuli');
        if (typeof table.putTargetItem === 'function') {
            await table.putTargetItem(gear);
        } else {
            await moveItemToStationSlot(bot, table, gear, 0, 1);
        }
        if (typeof table.putLapis === 'function') {
            await table.putLapis(lapisItem);
        } else {
            await moveItemToStationSlot(bot, table, lapisItem, 1, Math.min(3, lapisItem.count || 3));
        }

        // Ждём список доступных чар с таймаутом 2500 мс (без утечки setInterval)
        let pollTimer = null;
        let onReadyRef = null;
        const enchList = await withTimeout(
            new Promise((resolve) => {
                const readyList = () => Array.isArray(table.enchantments) && table.enchantments.some(e => (e?.level ?? 0) > 0);
                if (readyList()) return resolve(table.enchantments);
                const finish = () => {
                    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
                    if (onReadyRef) { table.removeListener?.('ready', onReadyRef); onReadyRef = null; }
                    resolve(table.enchantments);
                };
                onReadyRef = () => {
                    if (readyList()) finish();
                };
                table.on?.('ready', onReadyRef);
                pollTimer = setInterval(() => {
                    if (readyList()) finish();
                }, 60);
                pollTimer.unref?.();
            }),
            2500,
            () => {
                if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
                if (onReadyRef) { table.removeListener?.('ready', onReadyRef); onReadyRef = null; }
                return Array.isArray(table.enchantments) ? table.enchantments : [];
            }
        );
        if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
        if (onReadyRef) { table.removeListener?.('ready', onReadyRef); onReadyRef = null; }

        for (const idx of [2, 1, 0]) {
            const opt = enchList?.[idx];
            if (opt && Number(opt.level) > 0 && Number(opt.level) <= xpLevel) {
                chosenSlot = idx;
                break;
            }
        }

        if (chosenSlot >= 0) {
            if (typeof table.enchant === 'function') {
                await table.enchant(chosenSlot);
                enchanted = true;
            }
            if (typeof table.takeTargetItem === 'function') {
                await table.takeTargetItem();
            } else {
                await takeFromStationSlot(bot, table, 0);
            }
        }
    } finally {
        await returnLeftoversFromSlots(bot, table, [0, 1]);
        try { await table.close?.(); } catch { /* ignore */ }
        await pickupItems(bot, null, 3).catch(() => {});
    }

    return makeSkillResult({
        ok: enchanted,
        code: enchanted ? SKILL_CODES.OK : SKILL_CODES.BLOCKED,
        slot: chosenSlot,
        message: enchanted
            ? `Зачаровал ${ruLabel(gear.name)} (слот ${chosenSlot + 1})!`
            : `Не удалось зачаровать ${ruLabel(gear.name)} (недостаточно уровня опыта или стол не выдал чары).`,
    });
}

function hasAnyEnchantments(item) {
    if (!item) return false;
    if (Array.isArray(item.enchants) && item.enchants.length > 0) return true;
    const compEnch = item.componentMap?.get?.('enchantments') || item.components?.find?.(c => c.type === 'enchantments');
    if (compEnch) {
        const levels = compEnch.levels || compEnch.data?.levels || compEnch;
        if (levels && typeof levels === 'object' && Object.keys(levels).length > 0) return true;
    }
    const nbtEnch = item.nbt?.value?.Enchantments?.value?.value;
    if (Array.isArray(nbtEnch) && nbtEnch.length > 0) return true;
    return false;
}

function resolveInventoryMcSlot(slotIdx) {
    const s = Number(slotIdx);
    if (!Number.isFinite(s)) return null;
    if (s >= 36 && s <= 44) return `hotbar.${s - 36}`;
    if (s >= 9 && s <= 35) return `inventory.${s - 9}`;
    return null;
}

function collectDamagedSelfGear(bot, targetFilter = 'all') {
    const out = [];
    const seen = new Set();
    const filterKey = !targetFilter || targetFilter === 'all' ? null : String(targetFilter).toLowerCase();
    const matchItem = (item) => {
        if (!item?.name) return false;
        const dur = getItemDurabilityInfo(item);
        if (!dur || dur.used <= 0) return false;
        if (!filterKey) return true;
        if (filterKey === 'armor') {
            return /_(helmet|chestplate|leggings|boots)$/.test(item.name);
        }
        return item.name === filterKey || matchesFamily(filterKey, item.name);
    };

    const slotDefs = [
        [5, 'armor.head', 'head'],
        [6, 'armor.chest', 'torso'],
        [7, 'armor.legs', 'legs'],
        [8, 'armor.feet', 'feet'],
        [45, 'weapon.offhand', 'off-hand'],
    ];
    for (const [idx, mcSlot, equipDest] of slotDefs) {
        const it = bot.inventory?.slots?.[idx];
        if (it && !seen.has(it) && matchItem(it)) {
            seen.add(it);
            out.push({ item: it, mcSlot, equipDest, dur: getItemDurabilityInfo(it), hasMending: hasMendingEnchant(it), hasEnchants: hasAnyEnchantments(it) });
        }
    }
    if (bot.heldItem && !seen.has(bot.heldItem) && matchItem(bot.heldItem)) {
        seen.add(bot.heldItem);
        out.push({ item: bot.heldItem, mcSlot: 'weapon.mainhand', equipDest: 'hand', dur: getItemDurabilityInfo(bot.heldItem), hasMending: hasMendingEnchant(bot.heldItem), hasEnchants: hasAnyEnchantments(bot.heldItem) });
    }
    for (const it of (bot.inventory?.items?.() || [])) {
        if (it && !seen.has(it) && matchItem(it)) {
            seen.add(it);
            out.push({ item: it, mcSlot: resolveInventoryMcSlot(it.slot), equipDest: 'hand', dur: getItemDurabilityInfo(it), hasMending: hasMendingEnchant(it), hasEnchants: hasAnyEnchantments(it) });
        }
    }
    return out;
}

/**
 * 4. Умная самопочинка снаряжения бота («почини свою броню / почини себе меч / каску / нагрудник»):
 * - при OP: для предметов с Починкой выдаёт experience_bottle, кидает под себя и проверяет починку;
 *   для предметов без Починки (или если не починилось) чинит через консольную команду /item replace (или /give);
 * - без OP: использует имеющиеся пузырьки опыта или наковальню.
 */
export async function repairSelfGearSmart(bot, targetFilter = 'all', opts = {}) {
    if (!bot) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Бот не готов.' });
    }
    const damaged = collectDamagedSelfGear(bot, targetFilter);
    if (damaged.length === 0) {
        const label = targetFilter && targetFilter !== 'all' ? ruLabel(targetFilter) : 'снаряжение';
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            alreadyFull: true,
            message: `Моё ${label} уже полностью целое — починка не требуется!`,
        });
    }

    const botName = bot.username || 'HorizonBot';
    const slashRunner = opts.runSlash || ((cmd) => runServerSlashCommand(bot, cmd, { timeoutMs: 2500 }));
    const mendingTargets = damaged.filter(d => d.hasMending);
    const nonMendingTargets = damaged.filter(d => !d.hasMending);

    let usedXpBottles = 0;
    let usedConsoleReplace = 0;
    let noOp = false;

    // 1. Починка предметов с Починкой через пузырьки опыта (выдаём через /give при наличии OP и кидаем под себя!)
    if (mendingTargets.length > 0) {
        for (let round = 0; round < 3; round++) {
            const stillDamaged = collectDamagedSelfGear(bot, targetFilter).filter(d => d.hasMending);
            if (stillDamaged.length === 0) break;

            const totalMissingDur = stillDamaged.reduce((s, d) => s + (d.dur?.used || 0), 0);
            const needBottles = Math.min(32, Math.max(6, Math.ceil(totalMissingDur / 14)));

            let hasBottles = (bot.inventory?.items?.() || []).some(i => i.name === 'experience_bottle');
            if (!hasBottles && !noOp) {
                const giveRes = await slashRunner(`/give ${botName} minecraft:experience_bottle ${needBottles}`);
                if (giveRes?.code === SKILL_CODES.NO_PERMISSION || giveRes?.noPermission) {
                    noOp = true;
                } else {
                    await new Promise(r => setTimeout(r, opts.stepDelayMs ?? 120));
                    hasBottles = (bot.inventory?.items?.() || []).some(i => i.name === 'experience_bottle');
                }
            }
            if (!hasBottles) break;

            // Если чинимый инструмент в инвентаре (не броня) — берём его в левую руку, а пузырёк в правую!
            const toolTarget = stillDamaged.find(d => d.equipDest === 'hand');
            const prevOffhand = bot.inventory?.slots?.[45] || null;
            if (toolTarget) {
                bot._horizonMendingActive = true;
                try { await bot.equip?.(toolTarget.item, 'off-hand'); } catch { /* ignore */ }
            }
            try {
                const yaw = bot.entity?.yaw ?? 0;
                await bot.look?.(yaw, -Math.PI / 2, true);
                await new Promise(r => setTimeout(r, opts.lookWaitMs ?? 55));
                const throwCount = Math.min(needBottles, 16);
                for (let k = 0; k < throwCount; k++) {
                    const bottle = (bot.inventory?.items?.() || []).find(i => i.name === 'experience_bottle');
                    if (!bottle) break;
                    await bot.equip?.(bottle, 'hand');
                    bot.activateItem?.();
                    usedXpBottles++;
                    await new Promise(r => setTimeout(r, opts.throwDelayMs ?? 60));
                }
                await new Promise(r => setTimeout(r, opts.stepDelayMs ?? 180));
            } finally {
                if (toolTarget) {
                    if (prevOffhand) {
                        const freshOff = (bot.inventory?.items?.() || []).find(i => i.name === prevOffhand.name && (prevOffhand.type == null || i.type === prevOffhand.type)) || prevOffhand;
                        try { await bot.equip?.(freshOff, 'off-hand'); } catch { /* ignore */ }
                    }
                    bot._horizonMendingActive = false;
                }
            }
        }
    }

    // 1b. Для зачарованных предметов без Починки при OP сначала пробуем наложить Починку (/enchant) и починить опытом, не стирая чары!
    const enchantedNoMend = damaged.filter(d => d.hasEnchants && !d.hasMending);
    if (enchantedNoMend.length > 0 && !noOp) {
        let addedMending = false;
        const prevMain = bot.heldItem || null;
        for (const entry of enchantedNoMend) {
            try {
                const freshEntry = (bot.inventory?.items?.() || []).find(i => i.name === entry.item.name) || entry.item;
                await bot.equip?.(freshEntry, 'hand');
                const enchRes = await slashRunner(`/enchant ${botName} minecraft:mending 1`);
                if (enchRes?.code === SKILL_CODES.NO_PERMISSION || enchRes?.noPermission) {
                    noOp = true;
                    break;
                }
                if (enchRes?.ok !== false) addedMending = true;
                if (entry.equipDest && entry.equipDest !== 'hand') {
                    const freshArmor = (bot.inventory?.items?.() || []).find(i => i.name === entry.item.name) || entry.item;
                    await bot.equip?.(freshArmor, entry.equipDest).catch(() => {});
                }
            } catch { /* ignore */ }
        }
        if (addedMending && !noOp) {
            const needExp = Math.min(32, Math.max(8, enchantedNoMend.length * 8));
            await slashRunner(`/give ${botName} minecraft:experience_bottle ${needExp}`);
            await new Promise(r => setTimeout(r, opts.stepDelayMs ?? 120));
            const toolForOff = enchantedNoMend.find(e => e.equipDest === 'hand');
            const prevOff2 = bot.inventory?.slots?.[45] || null;
            if (toolForOff) {
                const freshTool = (bot.inventory?.items?.() || []).find(i => i.name === toolForOff.item.name) || toolForOff.item;
                bot._horizonMendingActive = true;
                try { await bot.equip?.(freshTool, 'off-hand'); } catch { /* ignore */ }
            }
            try {
                const yaw = bot.entity?.yaw ?? 0;
                await bot.look?.(yaw, -Math.PI / 2, true);
                await new Promise(r => setTimeout(r, opts.lookWaitMs ?? 55));
                for (let k = 0; k < needExp; k++) {
                    const bottle = (bot.inventory?.items?.() || []).find(i => i.name === 'experience_bottle');
                    if (!bottle) break;
                    await bot.equip?.(bottle, 'hand');
                    bot.activateItem?.();
                    usedXpBottles++;
                    await new Promise(r => setTimeout(r, opts.throwDelayMs ?? 60));
                }
            } finally {
                if (toolForOff) {
                    if (prevOff2) {
                        const freshOff2 = (bot.inventory?.items?.() || []).find(i => i.name === prevOff2.name && (prevOff2.type == null || i.type === prevOff2.type)) || prevOff2;
                        try { await bot.equip?.(freshOff2, 'off-hand'); } catch { /* ignore */ }
                    }
                    bot._horizonMendingActive = false;
                }
            }
        }
        if (prevMain && typeof bot.equip === 'function') {
            const freshMain = (bot.inventory?.items?.() || []).find(i => i.name === prevMain.name && (prevMain.type == null || i.type === prevMain.type)) || prevMain;
            try { await bot.equip(freshMain, 'hand'); } catch { /* ignore */ }
        }
    }

    // 2. Починка ТОЛЬКО незачарованных предметов через /item replace (никогда не стираем чары Защита 4 и не плодим дубли через /give!)
    const remainingAfterXp = collectDamagedSelfGear(bot, targetFilter).filter(d => !d.hasEnchants && Boolean(d.mcSlot));
    if (remainingAfterXp.length > 0 && !noOp) {
        for (const entry of remainingAfterXp) {
            const cmd = `/item replace entity ${botName} ${entry.mcSlot} with minecraft:${entry.item.name} 1`;
            const repRes = await slashRunner(cmd);
            if (repRes?.code === SKILL_CODES.NO_PERMISSION || repRes?.noPermission) {
                noOp = true;
                break;
            }
            if (repRes?.ok !== false) {
                usedConsoleReplace++;
            }
        }
    }

    // 3. Фоллбэк без OP: пробуем наковальню
    if (noOp && usedXpBottles === 0 && usedConsoleReplace === 0) {
        const anvilRes = await repairAtAnvilSmart(bot, targetFilter === 'all' ? null : targetFilter);
        if (anvilRes?.ok) return anvilRes;
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NO_PERMISSION,
            noOp: true,
            message: 'У меня нет прав OP для выдачи опыта/консольной починки, и рядом нет подходящей наковальни.',
        });
    }

    const stillLeft = collectDamagedSelfGear(bot, targetFilter);
    if (stillLeft.length > 0 && usedXpBottles === 0 && usedConsoleReplace === 0 && !noOp) {
        const anvilRes = await repairAtAnvilSmart(bot, targetFilter === 'all' ? null : targetFilter);
        if (anvilRes?.ok) return anvilRes;
    }
    const repairedAll = stillLeft.length === 0;
    return makeSkillResult({
        ok: usedXpBottles > 0 || usedConsoleReplace > 0,
        code: (usedXpBottles > 0 || usedConsoleReplace > 0) ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        usedXpBottles,
        usedConsoleReplace,
        repairedAll,
        mendingCount: mendingTargets.length,
        nonMendingCount: nonMendingTargets.length,
        message: usedXpBottles > 0 && usedConsoleReplace > 0
            ? `Починил снаряжение: кинул ${usedXpBottles} пузырьков опыта и обновил ${usedConsoleReplace} предм. через консоль!`
            : (usedXpBottles > 0
                ? `Починил снаряжение пузырьками опыта (использовано ${usedXpBottles} шт.)!`
                : (usedConsoleReplace > 0
                    ? `Починил снаряжение через консоль (${usedConsoleReplace} предм.)!`
                    : 'Не удалось починить снаряжение (0 предм. обработано).')),
    });
}
