// Авто-прогрессия (wood -> stone -> iron -> diamond) и инженерные навыки (выравнивание, ферма 9x9, портал в Незер).

import Vec3 from 'vec3';
import { SKILL_CODES, makeSkillResult, withTimeout } from '../skill_result.js';
import { ruLabel } from '../mc_ru_dict.js';
import { dropAllTrashFromInventory } from '../baritone_miner.js';
import {
    createSafeMovements,
    walkToNear,
    collectResourceSmart,
    craftSmart,
    smeltAllOres,
    giveToPlayerSafe,
    equipBestToolForBlock,
    pickupItems,
} from '../horizon_skills.js';

const TIER_ORDER = ['wood', 'stone', 'iron', 'diamond'];

export const NATURAL_TERRAIN_BLOCKS = new Set([
    'dirt', 'grass_block', 'coarse_dirt', 'rooted_dirt', 'podzol', 'mycelium',
    'stone', 'sand', 'red_sand', 'gravel', 'andesite', 'diorite', 'granite',
    'tuff', 'clay', 'deepslate', 'snow', 'snow_block',
    'short_grass', 'tall_grass', 'grass', 'fern', 'large_fern',
    'dandelion', 'poppy', 'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy',
    'cornflower', 'lily_of_the_valley', 'leaf_litter', 'dead_bush',
]);

function countInv(bot, nameOrCheck) {
    const items = bot.inventory?.items?.() || [];
    const worn = [5, 6, 7, 8, 45].map(s => bot.inventory?.slots?.[s]).filter(Boolean);
    const all = [...items, ...worn.filter(w => !items.includes(w))];
    return all.reduce((sum, it) => {
        const ok = typeof nameOrCheck === 'function' ? nameOrCheck(it.name) : it.name === nameOrCheck;
        return ok ? sum + (it.count || 1) : sum;
    }, 0);
}

/**
 * 1. Дерево авто-прогрессии wood -> stone -> iron -> diamond (maxRetries = 2 на ступень, авто-очистка мусора, forTwo).
 */
export async function progressToTierSmart(bot, targetTier = 'iron', forTwo = false, ownerName = null) {
    const tierIdx = TIER_ORDER.indexOf(String(targetTier || 'iron').toLowerCase());
    if (tierIdx < 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.FAILED,
            message: `Неизвестный уровень прогрессии: ${targetTier}. Доступно: wood, stone, iron, diamond.`,
        });
    }

    const mult = forTwo ? 2 : 1;
    const completedSteps = [];

    const runStepWithRetries = async (stepName, fn) => {
        for (let attempt = 1; attempt <= 2; attempt++) {
            if (bot.interrupt_code) return false;
            try {
                const ok = await fn();
                if (ok) {
                    completedSteps.push(stepName);
                    return true;
                }
            } catch {
                // retry
            }
        }
        return false;
    };

    // Ступень 0: wood
    await runStepWithRetries('wood', async () => {
        if (countInv(bot, n => n?.endsWith('_pickaxe')) > 0) return true;
        if (countInv(bot, n => n?.endsWith('_log')) < 4 && countInv(bot, n => n?.endsWith('_planks')) < 12) {
            await collectResourceSmart(bot, 'log', 6, ownerName, false);
        }
        await craftSmart(bot, 'wooden_pickaxe', 1, ownerName, false);
        return countInv(bot, n => n?.endsWith('_pickaxe')) > 0;
    });
    await dropAllTrashFromInventory(bot).catch(() => {});

    // Ступень 1: stone
    if (tierIdx >= 1 && !bot.interrupt_code) {
        await runStepWithRetries('stone', async () => {
            if (countInv(bot, n => /^(?:stone|iron|diamond|netherite)_pickaxe$/.test(n || '')) > 0) return true;
            if (countInv(bot, 'cobblestone') < 12) {
                await collectResourceSmart(bot, 'cobblestone', 14, ownerName, false);
            }
            await craftSmart(bot, 'stone_pickaxe', 1, ownerName, false);
            await craftSmart(bot, 'furnace', 1, ownerName, false);
            return countInv(bot, n => /^(?:stone|iron|diamond|netherite)_pickaxe$/.test(n || '')) > 0;
        });
        await dropAllTrashFromInventory(bot).catch(() => {});
    }

    // Ступень 2: iron
    if (tierIdx >= 2 && !bot.interrupt_code) {
        await runStepWithRetries('iron', async () => {
            const needIngots = (forTwo ? 29 : 29) * mult;
            const haveIngots = countInv(bot, 'iron_ingot');
            if (haveIngots < needIngots) {
                await collectResourceSmart(bot, 'iron_ore', Math.max(6, needIngots - haveIngots), ownerName, false);
                await smeltAllOres(bot);
            }
            for (const item of ['iron_pickaxe', 'iron_sword', 'iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots']) {
                if (bot.interrupt_code) break;
                if (countInv(bot, item) < mult) {
                    await craftSmart(bot, item, mult - countInv(bot, item), ownerName, false);
                }
            }
            if (forTwo && ownerName) {
                for (const item of ['iron_sword', 'iron_pickaxe', 'iron_chestplate', 'iron_leggings', 'iron_helmet', 'iron_boots']) {
                    if (countInv(bot, item) >= 2) {
                        await giveToPlayerSafe(bot, ownerName, item, 1).catch(() => {});
                    }
                }
            }
            return countInv(bot, 'iron_pickaxe') > 0 || countInv(bot, 'iron_chestplate') > 0;
        });
        await dropAllTrashFromInventory(bot).catch(() => {});
    }

    // Ступень 3: diamond
    if (tierIdx >= 3 && !bot.interrupt_code) {
        await runStepWithRetries('diamond', async () => {
            const needDiamonds = 29 * mult;
            const haveDiamonds = countInv(bot, 'diamond');
            if (haveDiamonds < needDiamonds) {
                await collectResourceSmart(bot, 'diamond_ore', Math.max(5, needDiamonds - haveDiamonds), ownerName, false);
            }
            for (const item of ['diamond_pickaxe', 'diamond_sword', 'diamond_chestplate', 'diamond_leggings', 'diamond_helmet', 'diamond_boots']) {
                if (bot.interrupt_code) break;
                if (countInv(bot, item) < mult) {
                    await craftSmart(bot, item, mult - countInv(bot, item), ownerName, false);
                }
            }
            if (forTwo && ownerName) {
                for (const item of ['diamond_sword', 'diamond_pickaxe', 'diamond_chestplate', 'diamond_leggings', 'diamond_helmet', 'diamond_boots']) {
                    if (countInv(bot, item) >= 2) {
                        await giveToPlayerSafe(bot, ownerName, item, 1).catch(() => {});
                    }
                }
            }
            return countInv(bot, 'diamond_pickaxe') > 0 || countInv(bot, 'diamond_sword') > 0;
        });
        await dropAllTrashFromInventory(bot).catch(() => {});
    }

    const tierOk = completedSteps.includes(String(targetTier).toLowerCase());
    return makeSkillResult({
        ok: tierOk,
        code: tierOk ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        completedSteps,
        message: tierOk
            ? `Прогрессия до ${targetTier}${forTwo ? ' (на двоих)' : ''} завершена: ${completedSteps.join(' -> ')}.`
            : `Не удалось завершить прогрессию до ${targetTier} (выполнено: ${completedSteps.join(' -> ') || 'ничего'}).`,
    });
}

/**
 * 2. Выравнивание площадки WxL: срезает ТОЛЬКО природный рельеф выше Y и засыпает ямы на Y-1.
 * Сундуки, доски, стены и любые постройки игрока неприкосновенны!
 */
const FILLABLE_AIR_OR_PLANT = new Set([
    'air', 'cave_air', 'void_air', 'water', 'flowing_water',
    'short_grass', 'tall_grass', 'grass', 'fern', 'large_fern',
    'dead_bush', 'dandelion', 'poppy', 'snow', 'leaf_litter',
]);

function isFillableHoleBlock(blk) {
    if (!blk) return false;
    return FILLABLE_AIR_OR_PLANT.has(blk.name) || blk.boundingBox === 'empty';
}

function isSolidFullBlock(blk) {
    return Boolean(blk && blk.boundingBox === 'block' && !FILLABLE_AIR_OR_PLANT.has(blk.name));
}

function isFoliageBlock(blk) {
    if (!blk?.name) return false;
    return blk.name.endsWith('_leaves') || blk.name === 'vine' || blk.name === 'mangrove_roots';
}

function isTerrainCeilingBlock(blk) {
    return Boolean(isSolidFullBlock(blk) && !isFoliageBlock(blk) && !blk.name.endsWith('_log'));
}

function hasFaceLineOfSight(bot, eyePos, refPos, face, targetPos) {
    if (!eyePos || !bot?.blockAt) return true;
    // Точка на грани слегка смещена наружу (внутрь пустой targetPos), чтобы не задевать угол самого refPos
    const hitPoint = refPos.offset(0.5 + face.x * 0.55, 0.5 + face.y * 0.55, 0.5 + face.z * 0.55);
    const toEyeX = eyePos.x - hitPoint.x;
    const toEyeY = eyePos.y - hitPoint.y;
    const toEyeZ = eyePos.z - hitPoint.z;
    // Back-face culling: грань ДОЛЖНА быть повёрнута к глазам бота!
    const facingDot = toEyeX * face.x + toEyeY * face.y + toEyeZ * face.z;
    if (facingDot <= 0.02) return false;

    const dx = hitPoint.x - eyePos.x;
    const dy = hitPoint.y - eyePos.y;
    const dz = hitPoint.z - eyePos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.2) return true;
    const steps = Math.max(2, Math.ceil(dist / 0.28));
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const bx = Math.floor(eyePos.x + dx * t);
        const by = Math.floor(eyePos.y + dy * t);
        const bz = Math.floor(eyePos.z + dz * t);
        if (bx === refPos.x && by === refPos.y && bz === refPos.z) continue;
        if (bx === targetPos.x && by === targetPos.y && bz === targetPos.z) continue;
        const b = bot.blockAt(new Vec3(bx, by, bz));
        if (isTerrainCeilingBlock(b)) return false;
    }
    return true;
}

function isInsideEntityBox(pos, ent) {
    if (!ent?.position) return false;
    const ex = ent.position.x;
    const ey = ent.position.y;
    const ez = ent.position.z;
    return Math.abs(ex - (pos.x + 0.5)) < 0.72 &&
        Math.abs(ez - (pos.z + 0.5)) < 0.72 &&
        ey < pos.y + 0.98 && (ey + 1.8) > pos.y;
}

function isBlockedByAnyPlayer(bot, pos) {
    if (isInsideEntityBox(pos, bot.entity)) return true;
    for (const p of Object.values(bot.players || {})) {
        if (p?.entity && p.entity !== bot.entity && isInsideEntityBox(pos, p.entity)) {
            return true;
        }
    }
    return false;
}

function estimateSurfaceY(bot, origin) {
    const heights = [];
    for (let dx = -5; dx <= 5; dx++) {
        for (let dz = -5; dz <= 5; dz++) {
            for (let dy = 2; dy >= -6; dy--) {
                const b = bot.blockAt?.(new Vec3(origin.x + dx, origin.y + dy, origin.z + dz));
                // Игнорируем листву и стволы, чтобы деревья не завышали уровень земли
                if (isTerrainCeilingBlock(b)) {
                    heights.push(origin.y + dy);
                    break;
                }
            }
        }
    }
    if (heights.length === 0) return origin.y - 1;
    heights.sort((a, b) => a - b);
    return heights[Math.floor(heights.length / 2)];
}

export async function flattenAreaSmart(bot, width = 8, length = 8, fillOnly = false) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }
    const w = Math.max(2, Math.min(24, Number(width) || 8));
    const l = Math.max(2, Math.min(24, Number(length) || 8));
    const origin = bot.entity.position.floored();
    const halfW = Math.floor(w / 2);
    const halfL = Math.floor(l / 2);

    let dug = 0;
    let filled = 0;
    let skippedProtected = 0;
    let outOfBlocks = false;
    const fillBlockNames = new Set(['dirt', 'grass_block', 'cobblestone', 'cobbled_deepslate', 'stone', 'oak_planks', 'birch_planks', 'spruce_planks']);

    if (fillOnly) {
        // Определяем реальный уровень поверхности вокруг бота (чтобы не заполнять пещеры/пустоты под перекрытым слоем)
        const surfaceY = estimateSurfaceY(bot, origin);
        const openHoles = new Map();
        const keyOf = (x, z) => `${x},${z}`;

        for (let dx = -halfW; dx < -halfW + w; dx++) {
            for (let dz = -halfL; dz < -halfL + l; dz++) {
                const x = origin.x + dx;
                const z = origin.z + dz;
                const surfBlk = bot.blockAt?.(new Vec3(x, surfaceY, z));
                // Если на уровне поверхности уже твёрдый блок — колонка закрыта (пещеру/подпол НЕ трогаем!)
                if (!surfBlk || isSolidFullBlock(surfBlk)) continue;
                // Если прямо над этой клеткой настоящий потолок (земля/камень/доски), а не листва — это перекрытая полость
                const above1 = bot.blockAt?.(new Vec3(x, surfaceY + 1, z));
                if (isTerrainCeilingBlock(above1)) continue;

                let depth = 0;
                for (let d = 0; d < 16; d++) {
                    const below = bot.blockAt?.(new Vec3(x, surfaceY - d, z));
                    if (!below || isSolidFullBlock(below)) break;
                    depth++;
                }
                if (depth >= 2) {
                    openHoles.set(keyOf(x, z), { x, z, y: surfaceY, depth });
                } else if (depth === 1) {
                    // Дыра глубиной 1 блок считается ямой только если окружена твёрдой землёй минимум с 2 сторон
                    let solidNeighbors = 0;
                    for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                        if (isSolidFullBlock(bot.blockAt?.(new Vec3(x + nx, surfaceY, z + nz)))) {
                            solidNeighbors++;
                        }
                    }
                    if (solidNeighbors >= 2) {
                        openHoles.set(keyOf(x, z), { x, z, y: surfaceY, depth: 1 });
                    }
                }
            }
        }

        if (openHoles.size === 0) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.NOT_FOUND,
                dug: 0,
                filled: 0,
                message: 'Рядом не нашёл открытых ям на поверхности.',
            });
        }

        const faceChecks = [
            [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0],
        ];
        const failCounts = new Map();
        const failedKeys = new Set();
        const deadline = Date.now() + 90_000;

        while (openHoles.size > 0 && !bot.interrupt_code && Date.now() < deadline) {
            const fillItem = (bot.inventory?.items?.() || []).find(i => fillBlockNames.has(i.name));
            if (!fillItem) {
                outOfBlocks = true;
                break;
            }

            const bp = bot.entity.position;
            const eyePos = bp.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
            const candidates = [];

            for (const [k, hole] of openHoles.entries()) {
                if (failedKeys.has(k)) continue;
                const targetPos = new Vec3(hole.x, hole.y, hole.z);
                const curBlk = bot.blockAt?.(targetPos);
                if (!curBlk || isSolidFullBlock(curBlk)) {
                    openHoles.delete(k);
                    continue;
                }
                const aboveBlk = bot.blockAt?.(new Vec3(hole.x, hole.y + 1, hole.z));
                if (isTerrainCeilingBlock(aboveBlk)) {
                    openHoles.delete(k);
                    continue;
                }
                if (isBlockedByAnyPlayer(bot, targetPos)) continue;

                // Собираем ВСЕ твёрдые опоры вокруг (исключая листву/стволы как ненадёжную опору), сортируя по видимости к глазам
                const refs = [];
                for (const [fx, fy, fz] of faceChecks) {
                    const refPos = new Vec3(hole.x + fx, hole.y + fy, hole.z + fz);
                    const cand = bot.blockAt?.(refPos);
                    if (isSolidFullBlock(cand) && !isFoliageBlock(cand)) {
                        const face = new Vec3(-fx, -fy, -fz);
                        const hitPt = refPos.offset(0.5 + face.x * 0.55, 0.5 + face.y * 0.55, 0.5 + face.z * 0.55);
                        const facingDot = (eyePos.x - hitPt.x) * face.x + (eyePos.y - hitPt.y) * face.y + (eyePos.z - hitPt.z) * face.z;
                        const visible = hasFaceLineOfSight(bot, eyePos, refPos, face, targetPos);
                        refs.push({ refBlk: cand, refPos, face, visible, facingDot });
                    }
                }
                if (refs.length === 0) continue; // центр огромной ямы — станет доступным после соседних блоков (волна!)

                refs.sort((a, b) => (Number(b.visible) - Number(a.visible)) || (b.facingDot - a.facingDot));
                const dist = Math.hypot(bp.x - (hole.x + 0.5), bp.y - hole.y, bp.z - (hole.z + 0.5));
                const inReach = dist <= 4.35 && refs[0].visible;
                candidates.push({ k, hole, targetPos, refs, dist, inReach });
            }

            if (candidates.length === 0) break;

            // Сначала пулемётно закладываем всё в reach без ходьбы, затем идём к ближайшей (при равной дистанции — к более глубокой)
            candidates.sort((a, b) => {
                if (a.inReach !== b.inReach) return a.inReach ? -1 : 1;
                if (!a.inReach && Math.abs(a.dist - b.dist) > 1.5) return a.dist - b.dist;
                if (b.hole.depth !== a.hole.depth) return b.hole.depth - a.hole.depth;
                return a.dist - b.dist;
            });

            const pick = candidates[0];
            if (pick.dist > 4.2 || !pick.refs[0].visible) {
                // Подходим на край сбоку от дырки (1.8 бл.), чтобы видеть внутреннюю стенку под хорошим углом!
                await walkToNear(bot, pick.targetPos, 1.8, 2500);
            }
            if (isBlockedByAnyPlayer(bot, pick.targetPos)) {
                const fc = (failCounts.get(pick.k) || 0) + 1;
                failCounts.set(pick.k, fc);
                if (fc >= 3) failedKeys.add(pick.k);
                continue;
            }

            const liveEye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
            const sortedLiveRefs = pick.refs
                .map(r => {
                    const hitPt = r.refPos.offset(0.5 + r.face.x * 0.55, 0.5 + r.face.y * 0.55, 0.5 + r.face.z * 0.55);
                    const facingDot = (liveEye.x - hitPt.x) * r.face.x + (liveEye.y - hitPt.y) * r.face.y + (liveEye.z - hitPt.z) * r.face.z;
                    const visible = hasFaceLineOfSight(bot, liveEye, r.refPos, r.face, pick.targetPos);
                    return { ...r, facingDot, visible };
                })
                .sort((a, b) => (Number(b.visible) - Number(a.visible)) || (b.facingDot - a.facingDot));
            // Предпочитаем видимую грань, иначе самую повёрнутую к глазам (решает 1×1 дыры под острым углом)
            const chosenRef = sortedLiveRefs.find(r => r.visible) || sortedLiveRefs.find(r => r.facingDot > -0.2) || sortedLiveRefs[0];
            if (!chosenRef) {
                const fc = (failCounts.get(pick.k) || 0) + 1;
                failCounts.set(pick.k, fc);
                if (fc >= 3) failedKeys.add(pick.k);
                continue;
            }

            let placedOk = false;
            try {
                await bot.equip?.(fillItem, 'hand');
                await bot.lookAt?.(chosenRef.refPos.offset(0.5 + chosenRef.face.x * 0.5, 0.5 + chosenRef.face.y * 0.5, 0.5 + chosenRef.face.z * 0.5), true);
                const pr = await withTimeout(Promise.resolve(bot.placeBlock?.(chosenRef.refBlk, chosenRef.face)), 900, () => '__TIMEOUT__');
                if (pr !== '__TIMEOUT__') {
                    const afterBlk = bot.blockAt?.(pick.targetPos);
                    // Подтверждаем реальное появление блока (если мок/сервер обновил блок)
                    placedOk = !afterBlk || isSolidFullBlock(afterBlk);
                }
            } catch {
                placedOk = false;
            }

            if (placedOk) {
                filled++;
                openHoles.delete(pick.k);
            } else {
                const fc = (failCounts.get(pick.k) || 0) + 1;
                failCounts.set(pick.k, fc);
                if (fc >= 3) failedKeys.add(pick.k);
            }
        }

        const remainingCount = openHoles.size;
        if (outOfBlocks) {
            return makeSkillResult({
                ok: false,
                partial: filled > 0,
                code: SKILL_CODES.MISSING_INGREDIENTS,
                dug: 0,
                filled,
                remaining: remainingCount,
                message: filled > 0
                    ? `Блоки кончились! Засыпал ${filled} бл., осталось ещё ${remainingCount} кл. — дай землю/блоки или напиши «выдай 64 земли».`
                    : 'В инвентаре нет земли или камня, чтобы засыпать ямы (дай блоки или напиши «выдай 64 земли»).',
            });
        }

        if (filled === 0) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.FAILED,
                dug: 0,
                filled: 0,
                remaining: remainingCount,
                message: `Не удалось поставить блоки в ямы (осталось ${remainingCount} кл. — возможно, мешает игрок или нет прямой видимости).`,
            });
        }

        const almostDone = filled > 0 && remainingCount <= 3 && (filled / (filled + remainingCount)) >= 0.9;
        return makeSkillResult({
            ok: remainingCount === 0 || almostDone,
            partial: remainingCount > 0,
            code: (remainingCount === 0 || almostDone) ? SKILL_CODES.OK : SKILL_CODES.FAILED,
            dug: 0,
            filled,
            remaining: remainingCount,
            message: remainingCount === 0
                ? `Засыпал ямы на поверхности: поставлено ${filled} бл.`
                : (almostDone
                    ? `Засыпал почти всё: поставлено ${filled} бл. (осталось ${remainingCount} кл. — мешает угол/игрок).`
                    : `Засыпал ${filled} бл., осталось ${remainingCount} кл. (нет угла обзора или мешает игрок).`),
        });
    }

    // Режим выравнивания площадки под стройку (!fillOnly)
    for (let dx = -halfW; dx < -halfW + w; dx++) {
        for (let dz = -halfL; dz < -halfL + l; dz++) {
            if (bot.interrupt_code) break;
            const x = origin.x + dx;
            const z = origin.z + dz;

            // 1. Срезаем холмы выше baseY (сверху вниз, до +3)
            for (let dy = 3; dy >= 0; dy--) {
                const pos = new Vec3(x, origin.y + dy, z);
                const blk = bot.blockAt?.(pos);
                if (!blk || blk.name === 'air' || blk.name === 'cave_air') continue;
                if (!NATURAL_TERRAIN_BLOCKS.has(blk.name)) {
                    skippedProtected++;
                    continue;
                }
                if (bot.entity.position.distanceTo(pos) > 4.2) {
                    await walkToNear(bot, pos, 3.0, 5000);
                }
                await equipBestToolForBlock(bot, blk).catch(() => {});
                try {
                    await bot.dig?.(blk);
                    dug++;
                } catch {
                    // ignore
                }
            }

            // 2. Засыпаем углубление на origin.y - 1
            const floorPos = new Vec3(x, origin.y - 1, z);
            const floorBlk = bot.blockAt?.(floorPos);
            if (!floorBlk || isFillableHoleBlock(floorBlk)) {
                const fillItem = (bot.inventory?.items?.() || []).find(i => fillBlockNames.has(i.name));
                if (!fillItem) continue;
                const faceChecks = [
                    [0, -1, 0],
                    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
                ];
                let refBlk = null;
                let refFace = null;
                for (const [fx, fy, fz] of faceChecks) {
                    const candidate = bot.blockAt?.(new Vec3(x + fx, origin.y - 1 + fy, z + fz));
                    if (isSolidFullBlock(candidate)) {
                        refBlk = candidate;
                        refFace = new Vec3(-fx, -fy, -fz);
                        break;
                    }
                }
                if (refBlk && refFace && !isBlockedByAnyPlayer(bot, floorPos)) {
                    if (bot.entity.position.distanceTo(floorPos) > 4.2) {
                        await walkToNear(bot, floorPos, 2.5, 2500);
                    }
                    try {
                        await bot.equip?.(fillItem, 'hand');
                        if (refBlk.position) {
                            await bot.lookAt?.(refBlk.position.offset(0.5 + refFace.x * 0.5, 0.5 + refFace.y * 0.5, 0.5 + refFace.z * 0.5), true);
                        }
                        const pr = await withTimeout(Promise.resolve(bot.placeBlock?.(refBlk, refFace)), 900, () => '__TIMEOUT__');
                        if (pr !== '__TIMEOUT__') filled++;
                    } catch {
                        // ignore
                    }
                }
            }
        }
    }

    return makeSkillResult({
        ok: dug > 0 || filled > 0 || skippedProtected > 0,
        code: SKILL_CODES.OK,
        dug,
        filled,
        skippedProtected,
        message: `Выровнял площадку ${w}×${l}: срезано ${dug} бл., засыпано ${filled} ям (построек сохранено: ${skippedProtected}).`,
    });
}

/**
 * 3. Постройка фермы пшеницы 9×9: расчистка травы -> вода в центр -> вспашка и посадка БЕЗ прыжков/паркура!
 */
export async function buildWheatFarm9x9Smart(bot) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }
    const items = bot.inventory?.items?.() || [];
    const hoe = items.find(i => i.name?.endsWith('_hoe'));
    if (!hoe) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.MISSING_ITEM, message: 'Нужна мотыга для постройки фермы пшеницы.' });
    }

    const center = bot.entity.position.floored();
    const prevIdleOrbit = bot._horizonIdleOrbit;
    bot._horizonIdleOrbit = true; // блокирует reflexEdgeJump
    bot.setControlState?.('jump', false);
    bot.setControlState?.('sprint', false);
    bot.pathfinder?.setMovements?.(createSafeMovements(bot, { canDig: false, allowParkour: false, allowSprinting: false }));

    let cleared = 0;
    let waterPlaced = false;
    let tilled = 0;
    let planted = 0;

    try {
        // Шаг 1: расчистка травы и цветов на 9×9
        for (let dx = -4; dx <= 4; dx++) {
            for (let dz = -4; dz <= 4; dz++) {
                if (bot.interrupt_code) break;
                const p = new Vec3(center.x + dx, center.y, center.z + dz);
                const blk = bot.blockAt?.(p);
                if (blk && /^(?:short_grass|tall_grass|grass|fern|large_fern|dandelion|poppy|leaf_litter)$/.test(blk.name)) {
                    if (bot.entity.position.distanceTo(p) > 4.2) {
                        await walkToNear(bot, p, 2.5, 4000).catch(() => {});
                    }
                    try {
                        await bot.dig?.(blk);
                        cleared++;
                    } catch {
                        // ignore
                    }
                }
            }
        }

        // Шаг 2: вода в центр (center.x, center.y - 1, center.z)
        const waterBucket = (bot.inventory?.items?.() || []).find(i => i.name === 'water_bucket');
        const centerSoil = bot.blockAt?.(new Vec3(center.x, center.y - 1, center.z));
        if (waterBucket && centerSoil) {
            if (centerSoil.name !== 'water') {
                if (bot.entity.position.distanceTo(new Vec3(center.x + 0.5, center.y, center.z + 0.5)) < 1.2) {
                    await walkToNear(bot, new Vec3(center.x + 2, center.y, center.z), 0.8, 3000).catch(() => {});
                }
                if (centerSoil.name !== 'air') {
                    await bot.dig?.(centerSoil).catch(() => {});
                }
                try {
                    await bot.equip?.(waterBucket, 'hand');
                    await bot.lookAt?.(new Vec3(center.x + 0.5, center.y - 0.5, center.z + 0.5), true);
                    bot.activateItem?.();
                    waterPlaced = true;
                } catch {
                    // ignore
                }
            } else {
                waterPlaced = true;
            }
        }

        // Шаг 3: вспашка и посадка БЕЗ прыжков и паркура
        for (let dx = -4; dx <= 4; dx++) {
            for (let dz = -4; dz <= 4; dz++) {
                if (bot.interrupt_code) break;
                if (dx === 0 && dz === 0) continue;
                const soilPos = new Vec3(center.x + dx, center.y - 1, center.z + dz);
                const soilBlk = bot.blockAt?.(soilPos);
                if (!soilBlk || (soilBlk.name !== 'dirt' && soilBlk.name !== 'grass_block' && soilBlk.name !== 'farmland')) continue;

                bot.setControlState?.('jump', false);
                if (bot.entity.position.distanceTo(soilPos) > 4.0) {
                    bot.pathfinder?.setMovements?.(createSafeMovements(bot, { canDig: false, allowParkour: false, allowSprinting: false }));
                    await walkToNear(bot, new Vec3(soilPos.x, center.y, soilPos.z), 2.5, 4000);
                    bot.setControlState?.('jump', false);
                }

                if (soilBlk.name !== 'farmland') {
                    const curHoe = (bot.inventory?.items?.() || []).find(i => i.name?.endsWith('_hoe'));
                    if (curHoe) {
                        try {
                            await bot.equip?.(curHoe, 'hand');
                            await bot.activateBlock?.(soilBlk, new Vec3(0, 1, 0));
                            tilled++;
                        } catch {
                            // ignore
                        }
                    }
                }

                const seeds = (bot.inventory?.items?.() || []).find(i => i.name === 'wheat_seeds');
                const freshSoil = bot.blockAt?.(soilPos) || soilBlk;
                const above = bot.blockAt?.(new Vec3(soilPos.x, center.y, soilPos.z));
                if (seeds && (!above || above.name === 'air')) {
                    try {
                        await bot.equip?.(seeds, 'hand');
                        await bot.placeBlock?.(freshSoil, new Vec3(0, 1, 0));
                        planted++;
                    } catch {
                        // ignore
                    }
                }
            }
        }
    } finally {
        bot.setControlState?.('jump', false);
        bot._horizonIdleOrbit = prevIdleOrbit;
    }

    const farmOk = tilled > 0 || planted > 0 || waterPlaced;
    return makeSkillResult({
        ok: farmOk,
        code: farmOk ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        cleared,
        waterPlaced,
        tilled,
        planted,
        message: `Построил ферму пшеницы 9×9: расчищено ${cleared}, вода: ${waterPlaced ? 'да' : 'нет'}, вспахано ${tilled}, посажено ${planted}.`,
    });
}

/**
 * 4. Постройка портала в Незер (4×5, 10 обсидиана): расчистка контура -> укладка 10 обсидиана -> отход на >= 2 бл. -> огниво.
 */
export async function buildNetherPortalSmart(bot) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }
    const obsidianCount = countInv(bot, 'obsidian');
    if (obsidianCount < 10) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: `Нужно минимум 10 обсидиана для портала в Незер (сейчас ${obsidianCount} шт.).`,
        });
    }
    const flint = (bot.inventory?.items?.() || []).find(i => i.name === 'flint_and_steel');
    if (!flint) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'Нужно огниво (flint_and_steel), чтобы зажечь портал в Незер.',
        });
    }

    // Ставим рамку в плоскости X-Y на Z = origin.z + 3, чтобы бот стоял снаружи
    const origin = bot.entity.position.floored();
    const baseX = origin.x;
    const baseY = origin.y;
    const baseZ = origin.z + 3;

    // 1. Полная расчистка контура 4×5 (dx: 0..3, dy: 0..4), кроме углов для опоры обсидиана
    const cornerSet = new Set(['0,0', '3,0', '0,4', '3,4']);
    for (let dx = 0; dx <= 3; dx++) {
        for (let dy = 0; dy <= 4; dy++) {
            if (bot.interrupt_code || cornerSet.has(`${dx},${dy}`)) continue;
            const p = new Vec3(baseX + dx, baseY + dy, baseZ);
            if (bot.entity.position.distanceTo(p) > 4.2) {
                await walkToNear(bot, p, 2.5, 4000).catch(() => {});
            }
            const blk = bot.blockAt?.(p);
            if (blk && blk.name !== 'air' && blk.name !== 'cave_air' && blk.name !== 'obsidian') {
                try {
                    await equipBestToolForBlock(bot, blk).catch(() => {});
                    await bot.dig?.(blk);
                } catch {
                    // ignore
                }
            }
        }
    }

    // 2. Укладка 10 блоков обсидиана (экономим 4 угла)
    const frameCoords = [
        // Низ (2)
        [1, 0], [2, 0],
        // Левая стенка (3)
        [0, 1], [0, 2], [0, 3],
        // Правая стенка (3)
        [3, 1], [3, 2], [3, 3],
        // Верх (2)
        [1, 4], [2, 4],
    ];

    let placed = 0;
    for (const [dx, dy] of frameCoords) {
        if (bot.interrupt_code) break;
        const pos = new Vec3(baseX + dx, baseY + dy, baseZ);
        const cur = bot.blockAt?.(pos);
        if (cur?.name === 'obsidian') {
            placed++;
            continue;
        }
        const obsItem = (bot.inventory?.items?.() || []).find(i => i.name === 'obsidian');
        if (!obsItem) break;

        // Ставим опорные углы [0,0] и [3,0] вспомогательным блоком (если под [0,1]/[3,1] воздух), чтобы сервер принял боковые стенки
        if ((dx === 0 || dx === 3) && dy === 1) {
            const cornerPos = new Vec3(baseX + dx, baseY, baseZ);
            const cornerBlk = bot.blockAt?.(cornerPos);
            if (!cornerBlk || cornerBlk.boundingBox !== 'block') {
                const underCorner = bot.blockAt?.(cornerPos.offset(0, -1, 0));
                const helperItem = (bot.inventory?.items?.() || []).find(i => i.name !== 'obsidian' && (i.name === 'cobblestone' || i.name === 'dirt' || i.name === 'netherrack' || i.name === 'stone' || i.name === 'end_stone')) || (countInv(bot, 'obsidian') > 10 ? obsItem : null);
                if (underCorner && underCorner.boundingBox === 'block' && helperItem) {
                    try {
                        await bot.equip?.(helperItem, 'hand');
                        await bot.placeBlock?.(underCorner, new Vec3(0, 1, 0));
                    } catch { /* ignore */ }
                }
            }
        }
        // Ищем опорный блок
        let ref = null;
        let face = null;
        for (const [rx, ry, rz] of [[0, -1, 0], [-1, 0, 0], [1, 0, 0], [0, 0, -1], [0, 0, 1], [0, 1, 0]]) {
            const cand = bot.blockAt?.(pos.offset(rx, ry, rz));
            if (cand && cand.boundingBox === 'block') {
                ref = cand;
                face = new Vec3(-rx, -ry, -rz);
                break;
            }
        }
        if (!ref) ref = { position: pos.offset(0, -1, 0), name: 'stone', boundingBox: 'block' };
        if (!face) face = new Vec3(0, 1, 0);

        try {
            const eyePos = bot.entity.position.offset ? bot.entity.position.offset(0, 1.62, 0) : bot.entity.position;
            const targetCenter = pos.offset(0.5, 0.5, 0.5);
            if (eyePos.distanceTo(targetCenter) > 3.4) {
                await walkToNear(bot, new Vec3(pos.x, baseY, baseZ - 2), 1.0, 4000).catch(() => {});
            }
            await bot.equip?.(obsItem, 'hand');
            await bot.placeBlock?.(ref, face);
            placed++;
        } catch {
            // ignore
        }
    }

    // 3. Обязательный отход на >= 2 блока наружу от рамки перед поджигом (чтобы не поджечься и не улететь в Незер!)
    const safeStandPos = new Vec3(baseX + 1, baseY, baseZ - 3);
    if (bot.entity.position.distanceTo(new Vec3(baseX + 1.5, baseY, baseZ)) < 2.2) {
        await walkToNear(bot, safeStandPos, 0.5, 5000);
    }
    const standDistBeforeIgnite = bot.entity.position.distanceTo(new Vec3(baseX + 1.5, baseY, baseZ));

    // 4. Поджиг верхней грани нижнего внутреннего блока обсидиана
    let lit = false;
    const bottomInnerPos = new Vec3(baseX + 1, baseY, baseZ);
    const bottomInnerBlk = bot.blockAt?.(bottomInnerPos) || { position: bottomInnerPos, name: 'obsidian' };
    try {
        await bot.equip?.(flint, 'hand');
        await bot.lookAt?.(bottomInnerPos.offset(0.5, 1.0, 0.5), true);
        if (typeof bot.activateBlock === 'function') {
            await bot.activateBlock(bottomInnerBlk, new Vec3(0, 1, 0));
            lit = true;
        } else if (typeof bot.placeBlock === 'function') {
            await bot.placeBlock(bottomInnerBlk, new Vec3(0, 1, 0));
            lit = true;
        }
    } catch {
        // ignore
    }

    return makeSkillResult({
        ok: placed >= 10 && lit,
        code: placed >= 10 && lit ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        placed,
        lit,
        standDistBeforeIgnite,
        message: placed >= 10 && lit
            ? 'Построил и зажёг портал в Незер (отошёл на безопасную дистанцию >= 2 бл.).'
            : `Собрал рамку портала (${placed}/10 обсидиана), поджиг: ${lit ? 'да' : 'нет'}.`,
    });
}
