// Планировщик крафта и требований к инструментам для Horizon (Mindcraft-CE):
// - определяет рецепты (через mcdata + резервная таблица базовых предметов выживания)
// - считает недостающие базовые ресурсы с учётом брёвен -> досок -> палок и верстака
// - строит план добычи/переплавки для недостающих ингредиентов
// - проверяет минимально необходимую кирку для каждого блока/руды

import * as mc from '../utils/mcdata.js';
import * as world from '../agent/library/world.js';
import { BLOCK_FAMILIES, ruLabel } from './mc_ru_dict.js';

const FALLBACK_RECIPES = {
    oak_planks: { ingredients: { log: 1 }, craftedCount: 4, needsTable: false },
    birch_planks: { ingredients: { birch_log: 1 }, craftedCount: 4, needsTable: false },
    spruce_planks: { ingredients: { spruce_log: 1 }, craftedCount: 4, needsTable: false },
    jungle_planks: { ingredients: { jungle_log: 1 }, craftedCount: 4, needsTable: false },
    acacia_planks: { ingredients: { acacia_log: 1 }, craftedCount: 4, needsTable: false },
    dark_oak_planks: { ingredients: { dark_oak_log: 1 }, craftedCount: 4, needsTable: false },
    mangrove_planks: { ingredients: { mangrove_log: 1 }, craftedCount: 4, needsTable: false },
    cherry_planks: { ingredients: { cherry_log: 1 }, craftedCount: 4, needsTable: false },
    pale_oak_planks: { ingredients: { pale_oak_log: 1 }, craftedCount: 4, needsTable: false },
    crimson_planks: { ingredients: { crimson_stem: 1 }, craftedCount: 4, needsTable: false },
    warped_planks: { ingredients: { warped_stem: 1 }, craftedCount: 4, needsTable: false },
    stick: { ingredients: { oak_planks: 2 }, craftedCount: 4, needsTable: false },
    crafting_table: { ingredients: { oak_planks: 4 }, craftedCount: 1, needsTable: false },
    torch: { ingredients: { coal: 1, stick: 1 }, craftedCount: 4, needsTable: false },
    furnace: { ingredients: { cobblestone: 8 }, craftedCount: 1, needsTable: true },
    chest: { ingredients: { oak_planks: 8 }, craftedCount: 1, needsTable: true },
    oak_door: { ingredients: { oak_planks: 6 }, craftedCount: 3, needsTable: true },
    red_bed: { ingredients: { white_wool: 3, oak_planks: 3 }, craftedCount: 1, needsTable: true },
    shield: { ingredients: { oak_planks: 6, iron_ingot: 1 }, craftedCount: 1, needsTable: true },
    bucket: { ingredients: { iron_ingot: 3 }, craftedCount: 1, needsTable: true },

    wooden_pickaxe: { ingredients: { oak_planks: 3, stick: 2 }, craftedCount: 1, needsTable: true },
    stone_pickaxe: { ingredients: { cobblestone: 3, stick: 2 }, craftedCount: 1, needsTable: true },
    iron_pickaxe: { ingredients: { iron_ingot: 3, stick: 2 }, craftedCount: 1, needsTable: true },
    diamond_pickaxe: { ingredients: { diamond: 3, stick: 2 }, craftedCount: 1, needsTable: true },

    wooden_axe: { ingredients: { oak_planks: 3, stick: 2 }, craftedCount: 1, needsTable: true },
    stone_axe: { ingredients: { cobblestone: 3, stick: 2 }, craftedCount: 1, needsTable: true },
    iron_axe: { ingredients: { iron_ingot: 3, stick: 2 }, craftedCount: 1, needsTable: true },
    diamond_axe: { ingredients: { diamond: 3, stick: 2 }, craftedCount: 1, needsTable: true },

    wooden_sword: { ingredients: { oak_planks: 2, stick: 1 }, craftedCount: 1, needsTable: true },
    stone_sword: { ingredients: { cobblestone: 2, stick: 1 }, craftedCount: 1, needsTable: true },
    iron_sword: { ingredients: { iron_ingot: 2, stick: 1 }, craftedCount: 1, needsTable: true },
    diamond_sword: { ingredients: { diamond: 2, stick: 1 }, craftedCount: 1, needsTable: true },

    wooden_shovel: { ingredients: { oak_planks: 1, stick: 2 }, craftedCount: 1, needsTable: true },
    stone_shovel: { ingredients: { cobblestone: 1, stick: 2 }, craftedCount: 1, needsTable: true },
    iron_shovel: { ingredients: { iron_ingot: 1, stick: 2 }, craftedCount: 1, needsTable: true },
    diamond_shovel: { ingredients: { diamond: 1, stick: 2 }, craftedCount: 1, needsTable: true },

    iron_helmet: { ingredients: { iron_ingot: 5 }, craftedCount: 1, needsTable: true },
    iron_chestplate: { ingredients: { iron_ingot: 8 }, craftedCount: 1, needsTable: true },
    iron_leggings: { ingredients: { iron_ingot: 7 }, craftedCount: 1, needsTable: true },
    iron_boots: { ingredients: { iron_ingot: 4 }, craftedCount: 1, needsTable: true },

    diamond_helmet: { ingredients: { diamond: 5 }, craftedCount: 1, needsTable: true },
    diamond_chestplate: { ingredients: { diamond: 8 }, craftedCount: 1, needsTable: true },
    diamond_leggings: { ingredients: { diamond: 7 }, craftedCount: 1, needsTable: true },
    diamond_boots: { ingredients: { diamond: 4 }, craftedCount: 1, needsTable: true },
};

const NO_TABLE_ITEMS = new Set([
    'oak_planks', 'birch_planks', 'spruce_planks', 'jungle_planks', 'acacia_planks',
    'dark_oak_planks', 'mangrove_planks', 'cherry_planks', 'pale_oak_planks',
    'crimson_planks', 'warped_planks', 'bamboo_planks',
    'stick', 'crafting_table', 'torch', 'lever', 'oak_button', 'stone_button',
]);

export const SMELTING_FUEL_PRIORITY = [
    'coal', 'charcoal', 'blaze_rod', 'coal_block', 'lava_bucket',
];

export function planksForLog(logName) {
    const clean = String(logName || '').replace(/^minecraft:/, '');
    if (!clean) return 'oak_planks';
    if (clean === 'crimson_stem' || clean === 'stripped_crimson_stem') return 'crimson_planks';
    if (clean === 'warped_stem' || clean === 'stripped_warped_stem') return 'warped_planks';
    const base = clean.replace(/^stripped_/, '').replace(/(?:_log|_wood|_stem|_hyphae)$/, '');
    if (!base || base === clean) return 'oak_planks';
    return `${base}_planks`;
}

/**
 * Выбирает из инвентаря самый многочисленный предмет среди заданных кандидатов (или предиката).
 */
export function pickDominantFamilyItem(bot, candidatesOrMatcher) {
    const items = bot?.inventory?.items?.() || [];
    const matcher = typeof candidatesOrMatcher === 'function'
        ? candidatesOrMatcher
        : (name) => Array.isArray(candidatesOrMatcher) && candidatesOrMatcher.includes(name);

    const totals = new Map();
    for (const item of items) {
        if (!item?.name || !matcher(item.name)) continue;
        totals.set(item.name, (totals.get(item.name) || 0) + (Number(item.count) || 0));
    }
    let bestName = null;
    let bestCount = 0;
    for (const [name, cnt] of totals.entries()) {
        if (cnt > bestCount) {
            bestCount = cnt;
            bestName = name;
        }
    }
    return bestName ? { name: bestName, count: bestCount } : null;
}

/**
 * Ищет уже установленный верстак или печь в радиусе (по умолчанию 20 бл.).
 */
export function findNearbyWorkstation(bot, blockName, radius = 20) {
    if (!bot) return null;
    try {
        if (typeof bot.findBlock === 'function') {
            const id = bot.registry?.blocksByName?.[blockName]?.id;
            if (id != null) {
                const blk = bot.findBlock({ matching: id, maxDistance: radius });
                if (blk) return blk;
            }
            const byName = bot.findBlock({ matching: (b) => b?.name === blockName, maxDistance: radius });
            if (byName) return byName;
        }
        return world.getNearestBlock(bot, blockName, radius) || null;
    } catch {
        return null;
    }
}

/**
 * Выбирает лучшее доступное топливо в инвентаре: уголь, древесный уголь, стержень ифрита, доски, палки.
 */
export function pickBestSmeltingFuel(bot) {
    const items = bot?.inventory?.items?.() || [];
    for (const name of SMELTING_FUEL_PRIORITY) {
        const found = pickDominantFamilyItem(bot, [name]);
        if (found) return found;
    }
    const planks = pickDominantFamilyItem(bot, (n) => n.endsWith('_planks'));
    if (planks) return planks;
    const logs = pickDominantFamilyItem(bot, (n) => n.endsWith('_log') || n.endsWith('_stem'));
    if (logs) return logs;
    const sticks = items.filter(i => i?.name === 'stick').reduce((s, i) => s + (i.count || 0), 0);
    if (sticks > 0) return { name: 'stick', count: sticks };
    return null;
}

const PICKAXE_TIER = {
    wooden_pickaxe: 1,
    golden_pickaxe: 1,
    stone_pickaxe: 2,
    copper_pickaxe: 2,
    iron_pickaxe: 3,
    diamond_pickaxe: 4,
    netherite_pickaxe: 5,
};

const BLOCK_MIN_PICKAXE = [
    [4, 'diamond_pickaxe', ['obsidian', 'crying_obsidian', 'ancient_debris', 'respawn_anchor']],
    [3, 'iron_pickaxe', ['diamond_ore', 'deepslate_diamond_ore', 'gold_ore', 'deepslate_gold_ore', 'redstone_ore', 'deepslate_redstone_ore', 'emerald_ore', 'deepslate_emerald_ore']],
    [2, 'stone_pickaxe', ['iron_ore', 'deepslate_iron_ore', 'copper_ore', 'deepslate_copper_ore', 'lapis_ore', 'deepslate_lapis_ore']],
    [1, 'wooden_pickaxe', ['stone', 'cobblestone', 'deepslate', 'cobbled_deepslate', 'coal_ore', 'deepslate_coal_ore', 'andesite', 'diorite', 'granite', 'tuff']],
];

/**
 * Возвращает рецепт предмета: { ingredients, craftedCount, needsTable } или null.
 */
export function getRecipeIngredients(itemName) {
    const clean = String(itemName || '').replace(/^minecraft:/, '');
    if (!clean) return null;

    try {
        const mcRecipes = mc.getItemCraftingRecipes(clean);
        if (Array.isArray(mcRecipes) && mcRecipes.length > 0) {
            const [ingredients, meta] = mcRecipes[0];
            if (ingredients && Object.keys(ingredients).length > 0) {
                const totalSlots = Object.values(ingredients).reduce((s, n) => s + Number(n || 0), 0);
                const shape = meta?.inShape || meta?.recipe?.inShape;
                const shapeNeedsTable = Array.isArray(shape) && (
                    shape.length > 2 || shape.some(row => Array.isArray(row) && row.length > 2)
                );
                const needsTable = FALLBACK_RECIPES[clean]?.needsTable ?? (!NO_TABLE_ITEMS.has(clean) && (shapeNeedsTable || totalSlots > 4));
                return {
                    ingredients: { ...ingredients },
                    craftedCount: Math.max(1, Number(meta?.craftedCount || 1)),
                    needsTable,
                };
            }
        }
    } catch {
        // mcdata может быть не инициализирован в unit-тестах
    }

    const fb = FALLBACK_RECIPES[clean];
    if (!fb) return null;
    return {
        ingredients: { ...fb.ingredients },
        craftedCount: fb.craftedCount,
        needsTable: fb.needsTable,
    };
}

function buildVirtualPool(bot) {
    const pool = {};
    let anyLogs = 0;
    let anyPlanks = 0;
    let anyCobble = 0;
    let anyWool = 0;

    for (const item of bot?.inventory?.items?.() || []) {
        const name = String(item?.name || '');
        const count = Number(item?.count || 0);
        if (!name || count <= 0) continue;
        pool[name] = (pool[name] || 0) + count;
        if (BLOCK_FAMILIES.log.includes(name) || name.endsWith('_log') || name.endsWith('_stem')) {
            anyLogs += count;
        }
        if (BLOCK_FAMILIES.planks.includes(name) || name.endsWith('_planks')) {
            anyPlanks += count;
        }
        if (name === 'cobblestone' || name === 'cobbled_deepslate' || name === 'blackstone') {
            anyCobble += count;
        }
        if (BLOCK_FAMILIES.wool.includes(name) || name.endsWith('_wool')) {
            anyWool += count;
        }
    }

    pool.__any_log = anyLogs;
    pool.__any_planks = anyPlanks;
    pool.__any_cobble = anyCobble;
    pool.__any_wool = anyWool;
    return pool;
}

function addMissing(missingMap, item, amount) {
    if (amount <= 0) return;
    missingMap.set(item, (missingMap.get(item) || 0) + amount);
}

function consumeIngredient(pool, missingMap, rawName, neededCount) {
    let need = Math.max(0, Math.ceil(Number(neededCount) || 0));
    if (need === 0) return;

    const name = String(rawName || '').replace(/^minecraft:/, '');

    if (name === 'log' || name === 'any_log') {
        const take = Math.min(pool.__any_log, need);
        pool.__any_log -= take;
        need -= take;
        if (need > 0) addMissing(missingMap, 'log', need);
        return;
    }
    if (name.endsWith('_log') || name.endsWith('_stem')) {
        const take = Math.min(pool[name] || 0, need);
        pool[name] = (pool[name] || 0) - take;
        pool.__any_log = Math.max(0, (pool.__any_log || 0) - take);
        need -= take;
        if (need > 0) addMissing(missingMap, name, need);
        return;
    }

    if (name === 'oak_planks' || name === 'planks' || name === 'any_planks') {
        const takePlanks = Math.min(pool.__any_planks, need);
        pool.__any_planks -= takePlanks;
        need -= takePlanks;
        if (need > 0) {
            const logsNeeded = Math.ceil(need / 4);
            const producedPlanks = logsNeeded * 4;
            consumeIngredient(pool, missingMap, 'log', logsNeeded);
            pool.__any_planks += producedPlanks - need;
        }
        return;
    }
    if (name.endsWith('_planks')) {
        const exact = pool[name] || 0;
        const takePlanks = Math.min(exact, need);
        pool[name] = exact - takePlanks;
        pool.__any_planks = Math.max(0, (pool.__any_planks || 0) - takePlanks);
        need -= takePlanks;
        if (need > 0) {
            const logName = name === 'crimson_planks'
                ? 'crimson_stem'
                : (name === 'warped_planks'
                    ? 'warped_stem'
                    : (name === 'bamboo_planks' ? 'bamboo_block' : name.replace(/_planks$/, '_log')));
            const logsNeeded = Math.ceil(need / 4);
            const producedPlanks = logsNeeded * 4;
            consumeIngredient(pool, missingMap, logName, logsNeeded);
            pool[name] = (pool[name] || 0) + producedPlanks - need;
            pool.__any_planks += producedPlanks - need;
        }
        return;
    }

    if (name === 'stick') {
        const takeSticks = Math.min(pool.stick || 0, need);
        pool.stick = (pool.stick || 0) - takeSticks;
        need -= takeSticks;
        if (need > 0) {
            const craftBatches = Math.ceil(need / 4);
            consumeIngredient(pool, missingMap, 'oak_planks', craftBatches * 2);
            pool.stick = (pool.stick || 0) + craftBatches * 4 - need;
        }
        return;
    }

    if (name === 'coal' || name === 'charcoal') {
        const takeCoal = Math.min(pool.coal || 0, need);
        pool.coal = (pool.coal || 0) - takeCoal;
        need -= takeCoal;
        if (need > 0) {
            const takeCharcoal = Math.min(pool.charcoal || 0, need);
            pool.charcoal = (pool.charcoal || 0) - takeCharcoal;
            need -= takeCharcoal;
        }
        if (need > 0) addMissing(missingMap, name, need);
        return;
    }

    if (name === 'cobblestone' || name === 'cobbled_deepslate' || name === 'blackstone') {
        const take = Math.min(pool.__any_cobble, need);
        pool.__any_cobble -= take;
        need -= take;
        if (need > 0) addMissing(missingMap, 'cobblestone', need);
        return;
    }

    if (name === 'white_wool' || name.endsWith('_wool')) {
        const take = Math.min(pool.__any_wool, need);
        pool.__any_wool -= take;
        need -= take;
        if (need > 0) addMissing(missingMap, 'white_wool', need);
        return;
    }

    const have = pool[name] || 0;
    const take = Math.min(have, need);
    pool[name] = have - take;
    need -= take;
    if (need > 0) addMissing(missingMap, name, need);
}

/**
 * Считает, каких базовых ресурсов не хватает боту для крафта `count` штук `itemName`.
 */
export function computeMissingIngredients(bot, itemName, count = 1) {
    const clean = String(itemName || '').replace(/^minecraft:/, '');
    const recipe = getRecipeIngredients(clean);
    if (!recipe) {
        return {
            canCraftNow: false,
            missing: [],
            needsTable: false,
            recipe: null,
            unknownRecipe: true,
        };
    }

    const goal = Math.max(1, Number(count) || 1);
    const batches = Math.ceil(goal / recipe.craftedCount);
    const pool = buildVirtualPool(bot);
    const missingMap = new Map();

    let hasTableNearby = false;
    try {
        hasTableNearby = Boolean(
            (pool.crafting_table || 0) > 0 ||
            findNearbyWorkstation(bot, 'crafting_table', 20)
        );
    } catch {
        hasTableNearby = (pool.crafting_table || 0) > 0;
    }

    if (recipe.needsTable && !hasTableNearby && clean !== 'crafting_table') {
        consumeIngredient(pool, missingMap, 'oak_planks', 4);
    }

    for (const [ing, perBatch] of Object.entries(recipe.ingredients)) {
        consumeIngredient(pool, missingMap, ing, Number(perBatch) * batches);
    }

    const missing = [...missingMap.entries()].map(([item, cnt]) => ({ item, count: cnt }));
    return {
        canCraftNow: missing.length === 0,
        missing,
        needsTable: recipe.needsTable,
        recipe,
        unknownRecipe: false,
    };
}

/**
 * Возвращает план добычи/переплавки для недостающего базового ингредиента.
 */
export function getGatherPlanForIngredient(itemName, count = 1) {
    const clean = String(itemName || '').replace(/^minecraft:/, '');
    const n = Math.max(1, Math.ceil(Number(count) || 1));

    if (clean === 'log' || clean.endsWith('_log') || clean.endsWith('_stem') || clean.endsWith('_planks')) {
        return { action: 'mine', block: 'log', count: n };
    }
    if (clean === 'cobblestone' || clean === 'cobbled_deepslate' || clean === 'stone') {
        return { action: 'mine', block: 'stone', count: n };
    }
    if (clean === 'coal' || clean === 'charcoal') {
        return { action: 'mine', block: 'coal_ore', count: n };
    }
    if (clean === 'iron_ingot') {
        return { action: 'mine_and_smelt', block: 'iron_ore', smeltItem: 'raw_iron', count: n };
    }
    if (clean === 'gold_ingot') {
        return { action: 'mine_and_smelt', block: 'gold_ore', smeltItem: 'raw_gold', count: n };
    }
    if (clean === 'copper_ingot') {
        return { action: 'mine_and_smelt', block: 'copper_ore', smeltItem: 'raw_copper', count: n };
    }
    if (clean === 'diamond') {
        return { action: 'mine', block: 'diamond_ore', count: n };
    }
    if (clean === 'emerald') {
        return { action: 'mine', block: 'emerald_ore', count: n };
    }
    if (clean === 'redstone') {
        return { action: 'mine', block: 'redstone_ore', count: n };
    }
    if (clean === 'lapis_lazuli') {
        return { action: 'mine', block: 'lapis_ore', count: n };
    }
    if (clean === 'sand' || clean === 'dirt' || clean === 'gravel' || clean === 'obsidian') {
        return { action: 'mine', block: clean, count: n };
    }
    return { action: 'mine', block: clean, count: n };
}

/**
 * Какая минимальная кирка нужна для добычи блока/руды (или null, если кирка не обязательна).
 */
export function getRequiredPickaxeForBlock(blockName) {
    const clean = String(blockName || '').replace(/^minecraft:/, '');
    for (const [minTier, pickaxe, blocks] of BLOCK_MIN_PICKAXE) {
        if (blocks.includes(clean)) {
            return { minTier, pickaxe };
        }
    }
    return null;
}

export function hasAdequatePickaxe(bot, blockName) {
    const req = getRequiredPickaxeForBlock(blockName);
    if (!req) return true;
    const items = bot?.inventory?.items?.() || [];
    let bestTier = 0;
    for (const item of items) {
        const tier = PICKAXE_TIER[item.name] || 0;
        if (tier > bestTier) bestTier = tier;
    }
    return bestTier >= req.minTier;
}

export function formatMissingRu(missing) {
    if (!Array.isArray(missing) || missing.length === 0) return '';
    return missing.map(m => `${ruLabel(m.item)} x${m.count}`).join(', ');
}
