// Эндгейм-навыки 1.21.6 / 26.3:
// 1. Дракон Края (уклонение от dragon_fireball и area_effect_cloud к центру (0,0), запрет лука по enderman, фаза perched, кристаллы в клетках)
// 2. Рейды (приоритет evoker -> vex -> witch -> ravager -> pillager -> vindicator, уклонение от evoker_fangs, атака vex без LOS <= 5 бл.)
// 3. Фарм опыта и авто-починка с Mending (чтение Data Components + NBT, _horizonMendingActive, временное снятие брони, возврат off-hand в finally)

import Vec3 from 'vec3';
import { SKILL_CODES, makeSkillResult } from '../skill_result.js';
import { ruLabel, matchesFamily } from '../mc_ru_dict.js';
import { getDimensionName } from '../world_memory.js';
import {
    detectIncomingProjectileThreat,
    scoreHostileThreat,
    chooseSafeCombatDir,
    safeCombatMove,
} from '../combat_engine.js';
import { hasClearSightBetween } from '../companion_ai.js';
import {
    equipBestWeapon,
    equipSmart,
    eatBestFood,
    getItemDurabilityInfo,
    isItemNearlyBroken,
    destroyEndCrystalSafe,
    BUILDING_BLOCKS,
    walkToNear,
} from '../horizon_skills.js';
import { solveArrowBallistics, getBowPredictor } from '../bow_sniper.js';
import { runServerSlashCommand } from '../server_commands.js';

const RAID_MOB_NAMES = new Set([
    'evoker', 'vex', 'witch', 'ravager', 'pillager', 'vindicator', 'illusioner',
]);

/**
 * Читает динамический радиус облака area_effect_cloud из метаданных + запас 1.5 бл.
 */
export function readAreaEffectCloudRadius(ent) {
    if (!ent) return 4.5;
    const raw = Number(ent.radius ?? ent.metadata?.[8] ?? ent.metadata?.[7] ?? 3.0);
    const base = Number.isFinite(raw) && raw > 0.2 && raw < 20 ? raw : 3.0;
    return base + 1.5;
}

/**
 * Вектор уклонения от угрозы в Энде с притяжением к центру острова (0, 0), чтобы не отступать к бездне.
 */
export function computeEndSafeDodgeVector(bot, hazardPos) {
    if (!bot?.entity?.position || !hazardPos) return null;
    const pos = bot.entity.position;
    let dx = pos.x - hazardPos.x;
    let dz = pos.z - hazardPos.z;
    const len = Math.hypot(dx, dz) || 1;
    dx /= len;
    dz /= len;

    const dim = getDimensionName(bot);
    if (dim.includes('end')) {
        // Вектор притяжения к центру острова (0, 0) ТОЛЬКО ближе к краю (> 26 бл.),
        // чтобы в центре не загонять бота обратно в облако дыхания у фонтана!
        const toCenterX = -pos.x;
        const toCenterZ = -pos.z;
        const distCenter = Math.hypot(toCenterX, toCenterZ);
        if (distCenter > 18) {
            const pullWeight = Math.min(0.85, 0.55 + ((distCenter - 18) / 30) * 0.3);
            const cx = toCenterX / distCenter;
            const cz = toCenterZ / distCenter;
            dx = dx * (1 - pullWeight) + cx * pullWeight;
            dz = dz * (1 - pullWeight) + cz * pullWeight;
            const nLen = Math.hypot(dx, dz) || 1;
            dx /= nLen;
            dz /= nLen;
        }
    }

    const safe = chooseSafeCombatDir(bot, dx, dz);
    if (safe) {
        return new Vec3(safe.dx ?? safe.x ?? dx, 0, safe.dz ?? safe.z ?? dz);
    }
    return new Vec3(dx, 0, dz);
}

export function isDragonPerched(dragon) {
    if (!dragon?.position) return false;
    if (dragon.perched === true) return true;
    // MC 1.21.6 ender_dragon phase metadata[16]: 5=SITTING_FLAMING, 6=SITTING_SCANNING, 7=SITTING_ATTACKING
    const phase = dragon.metadata?.[16];
    if (typeof phase === 'number') {
        return phase === 5 || phase === 6 || phase === 7;
    }
    const horizDistToFountain = Math.hypot(dragon.position.x, dragon.position.z);
    const speed = dragon.velocity ? Math.hypot(dragon.velocity.x || 0, dragon.velocity.z || 0) : 0;
    return horizDistToFountain <= 7.5 && dragon.position.y <= 68 && speed < 0.25;
}

export function shouldAvoidBowTarget(mob) {
    if (!mob) return false;
    const name = String(mob.name || '').toLowerCase();
    if (name === 'enderman') return true;
    if (name === 'ender_dragon' && isDragonPerched(mob)) return true;
    return false;
}

/**
 * Тактика боя против Дракона Края:
 * - уклонение от dragon_fireball и area_effect_cloud к центру (0, 0)
 * - тыква на голову / взгляд ниже глаз эндермена, никогда не стрелять из лука по enderman
 * - переключение на открытый кристалл после 2 заблокированных выстрелов по клетке
 * - переключение на меч при фазе perched у внутреннего края фонтана
 */
/**
 * Проверяет наличие и прочность лука/стрел в бою с Драконом.
 * При нехватке мгновенно выдаёт себе стак стрел или лук через OP (/give) с уведомлением в чат.
 */
export async function ensureDragonBowAndArrows(bot) {
    const items = bot?.inventory?.items?.() || [];
    const botName = bot?.username || 'HorizonBot';
    const now = Date.now();
    if (bot._horizonHasOp === false && now - (bot._lastDragonResupplyTryAt || 0) < 15000) {
        return { ok: false, actions: [], noOp: true };
    }
    const bows = items.filter(i => i?.name === 'bow' || i?.name === 'crossbow');
    const bestBow = bows
        .map(b => ({ b, dur: getItemDurabilityInfo(b) }))
        .sort((a, b) => (b.dur?.max > 0 ? b.dur.remaining : 384) - (a.dur?.max > 0 ? a.dur.remaining : 384))[0] || null;
    const bestRem = bestBow ? (bestBow.dur?.max > 0 ? bestBow.dur.remaining : 384) : 0;

    const arrowCount = items
        .filter(i => i?.name === 'arrow' || i?.name === 'spectral_arrow' || i?.name === 'tipped_arrow')
        .reduce((acc, i) => acc + (Number(i.count) || 0), 0);

    const actions = [];
    if (!bestBow || bestRem <= 15) {
        bot._lastDragonResupplyTryAt = now;
        bot.chat?.(!bestBow ? 'Ой, у меня нет лука — выдаю себе лук!' : 'Лук почти сломался — чиню/обновляю!');
        const res = await runServerSlashCommand(bot, `/give ${botName} minecraft:bow 1`).catch(() => null);
        if (res?.ok) {
            actions.push(!bestBow ? 'gave_bow' : 'repaired_bow');
            await new Promise(r => setTimeout(r, 200));
        }
    }

    if (arrowCount <= 2) {
        bot._lastDragonResupplyTryAt = now;
        bot.chat?.('Ой, кончились стрелы — выдаю себе стак!');
        const res = await runServerSlashCommand(bot, `/give ${botName} minecraft:arrow 64`).catch(() => null);
        if (res?.ok) {
            actions.push('gave_arrows');
            await new Promise(r => setTimeout(r, 200));
        }
    }
    return { ok: true, actions };
}

async function shootBallisticAtTarget(bot, targetEnt) {
    if (!bot?.entity?.position || !targetEnt?.position) return false;
    const fromEye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    const isDragon = targetEnt.name === 'ender_dragon';
    // По dragon.rs: фазы 0 (Holding) и 1 (Strafe) кружат вокруг башен и мансят влево-вправо
    const phaseId = typeof targetEnt.metadata?.[16] === 'number' ? targetEnt.metadata[16] : -1;
    const isCirclingPhase = isDragon && (phaseId === 0 || phaseId === 1);
    const maxDist = isCirclingPhase ? 34 : 52;
    if (isDragon && bot.entity.position.distanceTo(targetEnt.position) > maxDist) {
        return false;
    }
    const targetAimPoint = (ent) => ent.position.offset(0, isDragon ? 1.5 : 0.8, 0);
    // Никогда не стреляем сквозь обсидиановые башни!
    if (!hasClearSightBetween(bot, fromEye, targetAimPoint(targetEnt))) {
        return false;
    }
    const items = bot.inventory?.items?.() || [];
    const bow = items
        .filter(i => i?.name === 'bow' || i?.name === 'crossbow')
        .sort((a, b) => ((b.maxDurability || 384) - (b.durabilityUsed || 0)) - ((a.maxDurability || 384) - (a.durabilityUsed || 0)))[0];
    const hasArrows = items.some(i => i?.name === 'arrow' || i?.name === 'spectral_arrow' || i?.name === 'tipped_arrow');
    if (!bow || !hasArrows) return false;
    const predictor = getBowPredictor(bot);
    predictor.observe(targetEnt, Date.now());
    const dragonCal = isCirclingPhase
        ? { leadScale: 0.45, gravityBias: 0.0 }
        : { leadScale: 1.0, gravityBias: 0.0 };
    const sol = solveArrowBallistics(bot.entity.position, targetEnt, {
        bot,
        weaponName: bow.name,
        predictor,
        mob: targetEnt,
        calibration: dragonCal,
        chargeTicks: 20,
    });
    if (!sol || !Number.isFinite(sol.yaw) || !Number.isFinite(sol.pitch)) return false;
    let fired = false;
    try {
        await bot.equip?.(bow, 'hand');
        await bot.look?.(sol.yaw, sol.pitch, true);
        bot.activateItem?.();
        const chargeMs = bow.name === 'crossbow' ? 1300 : 1050;
        const t0 = Date.now();
        while (!bot.interrupt_code && Date.now() - t0 < chargeMs) {
            if (!targetEnt?.position || targetEnt.isValid === false || (targetEnt.id != null && bot.entities && !bot.entities[targetEnt.id])) {
                return false;
            }
            if (findEndHazardEntity(bot)) {
                return false;
            }
            // Если дракон залетел за обсидиановую башню или сел на фонтан (иммунитет) — отменяем выстрел!
            const liveEye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
            if ((isDragon && isDragonPerched(targetEnt)) || !hasClearSightBetween(bot, liveEye, targetAimPoint(targetEnt))) {
                return false;
            }
            predictor.observe(targetEnt, Date.now());
            const upd = solveArrowBallistics(bot.entity.position, targetEnt, {
                bot,
                weaponName: bow.name,
                predictor,
                mob: targetEnt,
                calibration: dragonCal,
                chargeTicks: 20,
            });
            if (upd && Number.isFinite(upd.yaw) && Number.isFinite(upd.pitch)) {
                await bot.look?.(upd.yaw, upd.pitch, true);
            }
            await new Promise(r => setTimeout(r, 95));
        }
        if (bot.interrupt_code) {
            return false;
        }
        await new Promise(r => setTimeout(r, 55));
        bot.deactivateItem?.();
        fired = true;
        if (bow.name === 'crossbow' && !bot.interrupt_code) {
            await new Promise(r => setTimeout(r, 60));
            bot.activateItem?.();
            await new Promise(r => setTimeout(r, 60));
            bot.deactivateItem?.();
        }
        return true;
    } catch {
        return false;
    } finally {
        if (!fired) {
            const curSlot = bot.quickBarSlot ?? 0;
            let altSlot = (curSlot + 1) % 9;
            for (let i = 1; i < 9; i++) {
                const cand = (curSlot + i) % 9;
                const slotItem = bot.inventory?.slots?.[36 + cand];
                if (!slotItem || slotItem.type !== bow.type) {
                    altSlot = cand;
                    break;
                }
            }
            try { bot.setQuickBarSlot?.(altSlot); } catch { /* ignore */ }
            bot.usingHeldItem = false;
        }
    }
}

function hasIronBarsBetween(bot, fromPos, toPos) {
    if (typeof bot?.blockAt !== 'function' || !fromPos || !toPos) return false;
    const dx = toPos.x - fromPos.x;
    const dy = toPos.y - fromPos.y;
    const dz = toPos.z - fromPos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.6) return false;
    const steps = Math.min(240, Math.ceil(dist / 0.35));
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const blk = bot.blockAt(new Vec3(
            Math.floor(fromPos.x + dx * t),
            Math.floor(fromPos.y + dy * t),
            Math.floor(fromPos.z + dz * t),
        ));
        if (blk?.name === 'iron_bars') return true;
    }
    return false;
}

/**
 * Точно определяет, окружён ли кристалл Энда железной клеткой (iron_bars в кубе [-2..2]x[0..3]x[-2..2]
 * вокруг кристалла или прямо на линии выстрела). Открытый кристалл на высокой башне НЕ считается клеткой!
 */
export function isCrystalInIronCage(bot, crystal) {
    if (!bot?.blockAt || !crystal?.position) return false;
    const base = crystal.position.floored();
    for (let dy = 0; dy <= 3; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
            for (let dz = -2; dz <= 2; dz++) {
                if (Math.abs(dx) < 2 && Math.abs(dz) < 2 && dy < 3) continue; // проверяем стенки и крышу клетки
                const b = bot.blockAt(new Vec3(base.x + dx, base.y + dy, base.z + dz));
                if (b?.name === 'iron_bars') return true;
            }
        }
    }
    if (bot.entity?.position) {
        const fromEye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
        if (hasIronBarsBetween(bot, fromEye, crystal.position.offset(0, 1.0, 0))) return true;
    }
    return false;
}

function readActualCloudDodgeRadius(ent) {
    if (!ent) return 5.6;
    const raw = Number(ent.radius ?? ent.metadata?.[8] ?? ent.metadata?.[7] ?? 5.0);
    const base = Number.isFinite(raw) && raw > 0.2 && raw < 20 ? Math.max(4.8, raw) : 5.0;
    return base + 0.9;
}

function findEndHazardEntity(bot) {
    if (!bot?.entity?.position || !bot.entities) return null;
    for (const ent of Object.values(bot.entities)) {
        if (!ent?.position || ent.isValid === false) continue;
        if (ent.name === 'dragon_fireball' && bot.entity.position.distanceTo(ent.position) <= 18) {
            return { kind: 'fireball', entity: ent };
        }
        if (ent.name === 'area_effect_cloud') {
            const safeR = readActualCloudDodgeRadius(ent);
            const dy = Math.abs(bot.entity.position.y - ent.position.y);
            if (dy <= 3.5 && Math.hypot(bot.entity.position.x - ent.position.x, bot.entity.position.z - ent.position.z) <= safeR) {
                return { kind: 'cloud', entity: ent, safeRadius: safeR };
            }
        }
    }
    return null;
}

async function sprintDodgeEndHazard(bot, dodgeVec, hazardPos, durationMs = 520) {
    if (!bot?.entity?.position || !dodgeVec) return;
    bot.pathfinder?.setGoal?.(null);
    const before = bot.entity.position.clone();
    const yaw = Math.atan2(-dodgeVec.x, -dodgeVec.z);
    if (typeof bot.setControlState === 'function') {
        await safeCombatMove(bot, { dx: dodgeVec.x, dz: dodgeVec.z, yaw }, durationMs, null, { sprint: true, jumpIfBlocked: true }).catch(() => {});
    }
    // Если упёрся в бедроковый столб фонтана/стенку (сдвинулся < 0.5 бл.) — обходим через pathfinder или уходим под 90°!
    if (bot.entity.position.distanceTo(before) < 0.5) {
        const origin = hazardPos || before;
        const escapePt = new Vec3(
            origin.x + dodgeVec.x * 10,
            before.y,
            origin.z + dodgeVec.z * 10
        );
        if (typeof bot.pathfinder?.goto === 'function') {
            await walkToNear(bot, escapePt, 2.0, 1400).catch(() => {});
        }
        if (bot.entity.position.distanceTo(before) < 0.5 && typeof bot.setControlState === 'function') {
            // Запасной поворот на 90° вбок от препятствия (обход столба) + прыжок
            const sideYaw = yaw + Math.PI / 2;
            try {
                await bot.look?.(sideYaw, 0, true);
                bot.setControlState('sprint', true);
                bot.setControlState('forward', true);
                bot.setControlState('jump', true);
                await new Promise(r => setTimeout(r, 420));
            } finally {
                bot.setControlState('jump', false);
                bot.setControlState('forward', false);
                bot.setControlState('sprint', false);
            }
        }
    }
}

function getDragonSafeStandPos(bot, dragon) {
    const base = dragon.position;
    const clouds = Object.values(bot.entities || {}).filter(e => e?.position && e.name === 'area_effect_cloud' && e.isValid !== false);
    // Держимся СНАРУЖИ бедроковой чаши фонтана (радиус 3.8..4.2 бл.), строго ВНЕ облаков дыхания!
    const candidates = [
        new Vec3(4.0, 0, 0), new Vec3(-4.0, 0, 0),
        new Vec3(0, 0, 4.0), new Vec3(0, 0, -4.0),
        new Vec3(3.0, 0, 3.0), new Vec3(-3.0, 0, 3.0),
        new Vec3(3.0, 0, -3.0), new Vec3(-3.0, 0, -3.0),
    ];
    let best = null;
    let bestScore = -Infinity;
    for (const off of candidates) {
        const pt = new Vec3(base.x + off.x, Math.min(bot.entity.position.y, base.y), base.z + off.z);
        // Если точка залита облаком дыхания — ни в коем случае туда не встаём!
        if (isPosInsideEndCloud(bot, pt, 0.5)) continue;
        let minCloud = Infinity;
        for (const c of clouds) {
            minCloud = Math.min(minCloud, Math.hypot(pt.x - c.position.x, pt.z - c.position.z));
        }
        const distBot = bot.entity.position.distanceTo(pt);
        const score = (clouds.length > 0 ? Math.min(minCloud, 14) * 3 : 0) - distBot * 0.25;
        if (score > bestScore) {
            bestScore = score;
            best = pt;
        }
    }
    return best; // null, если вокруг фонтана ВСЁ залито дыханием!
}

export function isEndermanAggro(bot, ent, now = Date.now()) {
    if (!ent?.position || ent.name !== 'enderman' || ent.isValid === false) return false;
    const aggroMap = bot._horizonAggroEndermen || (bot._horizonAggroEndermen = new Map());
    if (ent.metadata?.[17] === true || ent.metadata?.[18] === true) {
        aggroMap.set(ent.id, now + 15000);
        return true;
    }
    if (bot._lastAttackerId === ent.id && now - (bot._lastHurtAt || 0) <= 6000) {
        aggroMap.set(ent.id, now + 15000);
        return true;
    }
    const exp = aggroMap.get(ent.id) || 0;
    if (exp > now) return true;
    if (exp) aggroMap.delete(ent.id);
    return false;
}

export function findAggroEndermen(bot, maxDist = 20) {
    if (!bot?.entity?.position || !bot.entities) return [];
    const now = Date.now();
    return Object.values(bot.entities)
        .filter(e => e?.position && e.name === 'enderman' && e.isValid !== false &&
            bot.entity.position.distanceTo(e.position) <= maxDist &&
            isEndermanAggro(bot, e, now))
        .sort((a, b) => bot.entity.position.distanceTo(a.position) - bot.entity.position.distanceTo(b.position));
}

// Точные размеры хитбоксов частей дракона из horizon-client/src/game/mobs/dragon.rs:596-605
const DRAGON_PART_SIZES = [
    [1.0, 1.0], // 0: head  (id + 1) — 100% урона
    [3.0, 3.0], // 1: neck  (id + 2) — 100% урона
    [5.0, 3.0], // 2: body  (id + 3) — 25% + 1 урона
    [2.0, 2.0], // 3: tail1 (id + 4)
    [2.0, 2.0], // 4: tail2 (id + 5)
    [2.0, 2.0], // 5: tail3 (id + 6)
    [4.0, 2.0], // 6: wing1 (id + 7)
    [4.0, 2.0], // 7: wing2 (id + 8)
];

/**
 * Вычисляет мировые позиции и ID суб-частей дракона (head=id+1, neck=id+2, body=id+3)
 * по формуле place_dragon_parts из dragon.rs:2863-2901.
 * Horizon Rust (lan_actions/interaction.rs:634) отклоняет удары по родительскому dragon.id
 * и принимает ТОЛЬКО entityId в диапазоне dragon.id+1 .. dragon.id+8!
 */
export function computeDragonParts(dragon) {
    if (!dragon?.position) return [];
    const p = dragon.position;
    // Mineflayer yaw = Math.PI - notchianYawRad => sin(notchian)=sin(yaw), -cos(notchian)=cos(yaw)
    const yaw = Number(dragon.yaw ?? 0);
    const s = Math.sin(yaw);
    const c = Math.cos(yaw);
    const sitting = isDragonPerched(dragon);
    const yOff = sitting ? -1.0 : 0.0;
    const baseId = Number(dragon.id) || 0;

    const mk = (partIdx, x, y, z, dmgScale) => {
        const [w, h] = DRAGON_PART_SIZES[partIdx];
        const pos = new Vec3(x, y, z);
        return {
            partIdx,
            id: baseId + 1 + partIdx,
            name: partIdx === 0 ? 'head' : (partIdx === 1 ? 'neck' : 'body'),
            pos,
            center: new Vec3(x, y + h * 0.5, z),
            w,
            h,
            dmgScale,
        };
    };

    return [
        mk(0, p.x + s * 6.5, p.y + yOff, p.z + c * 6.5, 1.0),
        mk(1, p.x + s * 5.5, p.y + yOff, p.z + c * 5.5, 1.0),
        mk(2, p.x + s * 0.5, p.y, p.z + c * 0.5, 0.25),
    ];
}

function distToPartAabb(eyePos, part) {
    const hw = part.w * 0.5;
    const cx = Math.max(part.pos.x - hw, Math.min(eyePos.x, part.pos.x + hw));
    const cy = Math.max(part.pos.y, Math.min(eyePos.y, part.pos.y + part.h));
    const cz = Math.max(part.pos.z - hw, Math.min(eyePos.z, part.pos.z + hw));
    return Math.hypot(eyePos.x - cx, eyePos.y - cy, eyePos.z - cz);
}

/**
 * Выбирает лучшую суб-часть дракона для удара мечом (dragon.id + 1/2/3):
 * предпочитает neck/head (100% урона), если они в досягаемости и вне дыхания; иначе body (id+3, 5x3x5).
 */
export function pickBestDragonMeleePart(bot, dragon) {
    const parts = computeDragonParts(dragon);
    if (!parts.length || !bot?.entity?.position) return null;
    const eyePos = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
    const clouds = Object.values(bot.entities || {}).filter(e => e?.position && e.name === 'area_effect_cloud' && e.isValid !== false);
    const phase = dragon.metadata?.[16];

    const scored = parts.map(part => {
        const reachDist = distToPartAabb(eyePos, part);
        let minCloud = Infinity;
        for (const cl of clouds) minCloud = Math.min(minCloud, part.pos.distanceTo(cl.position));
        const safeFromBreath = (phase !== 5 || part.partIdx === 2) && minCloud > 4.5;
        const inReach = reachDist <= 3.6;
        return { part, reachDist, inReach, safeFromBreath };
    });

    // 1. В досягаемости + безопасно + 100% урона (neck/head)
    const ideal = scored.find(s => s.inReach && s.safeFromBreath && s.part.dmgScale >= 1.0);
    if (ideal) return ideal;
    // 2. В досягаемости body (5x3x5 прямо над фонтаном!)
    const bodyInReach = scored.find(s => s.inReach && s.part.partIdx === 2);
    if (bodyInReach) return bodyInReach;
    // 3. Любая часть в досягаемости
    const anyInReach = scored.find(s => s.inReach);
    if (anyInReach) return anyInReach;
    // 4. Ближайшая часть (body по умолчанию при Flaming)
    scored.sort((a, b) => a.reachDist - b.reachDist);
    return scored[0];
}

export async function ensureDragonCombatKit(bot) {
    if (!bot?.inventory?.items) return;
    const now = Date.now();
    if (now - (bot._lastDragonKitCheckAt || 0) < 4000) return;
    bot._lastDragonKitCheckAt = now;

    const botName = bot.username || 'HorizonBot';
    const hasOp = bot._horizonHasOp !== false;

    // 1. Тотем бессмертия в левую руку (ЗАРАНЕЕ, чтобы дракон не шотнул за 1 секунду!)
    const offhand = bot.inventory?.slots?.[45];
    if (offhand?.name !== 'totem_of_undying') {
        let totem = bot.inventory.items().find(i => i?.name === 'totem_of_undying');
        if (!totem && hasOp) {
            const r = await runServerSlashCommand(bot, `/give ${botName} minecraft:totem_of_undying 1`).catch(() => null);
            if (r?.ok) {
                await new Promise(r2 => setTimeout(r2, 180));
                totem = bot.inventory.items().find(i => i?.name === 'totem_of_undying');
            }
        }
        if (totem) {
            await bot.equip?.(totem, 'off-hand').catch(() => {});
        }
    }

    // 2. Броня: сначала надеваем лучшую из инвентаря (НЕ снимая тыкву с головы в Энде!); если слоты пусты и есть OP — выдаём алмазную
    const wearingPumpkin = bot.inventory?.slots?.[5]?.name === 'carved_pumpkin';
    if (!wearingPumpkin) {
        await equipSmart(bot, 'armor').catch(() => {});
    }
    if (hasOp) {
        const armorNeeds = [
            [5, 'diamond_helmet', 'head'],
            [6, 'diamond_chestplate', 'torso'],
            [7, 'diamond_leggings', 'legs'],
            [8, 'diamond_boots', 'feet'],
        ];
        let gaveArmor = false;
        for (const [slotIdx, itemName, dest] of armorNeeds) {
            if (slotIdx === 5 && wearingPumpkin) continue;
            if (!bot.inventory?.slots?.[slotIdx]) {
                const r = await runServerSlashCommand(bot, `/give ${botName} minecraft:${itemName} 1`).catch(() => null);
                if (r?.ok) gaveArmor = true;
            } else if (wearingPumpkin) {
                continue;
            }
            void dest;
        }
        if (gaveArmor) {
            await new Promise(r => setTimeout(r, 200));
            if (wearingPumpkin) {
                for (const [slotIdx, itemName, dest] of armorNeeds) {
                    if (slotIdx === 5 || bot.inventory?.slots?.[slotIdx]) continue;
                    const piece = bot.inventory.items().find(i => i?.name === itemName);
                    if (piece) await bot.equip?.(piece, dest).catch(() => {});
                }
            } else {
                await equipSmart(bot, 'armor').catch(() => {});
            }
        }
    }

    // 3. Золотые яблоки и эндер-жемчуг для отхила и быстрого отрыва от эндерменов/подкидывания
    const foodItems = bot.inventory.items().filter(i =>
        i?.name === 'golden_apple' || i?.name === 'enchanted_golden_apple' ||
        i?.name === 'cooked_beef' || i?.name === 'cooked_porkchop' || i?.name === 'golden_carrot'
    );
    const totalFood = foodItems.reduce((s, i) => s + (Number(i.count) || 0), 0);
    if (totalFood < 2 && hasOp) {
        await runServerSlashCommand(bot, `/give ${botName} minecraft:golden_apple 8`).catch(() => null);
        await new Promise(r => setTimeout(r, 150));
    }
    const pearlCount = bot.inventory.items()
        .filter(i => i?.name === 'ender_pearl')
        .reduce((s, i) => s + (Number(i.count) || 0), 0);
    if (pearlCount < 2 && hasOp) {
        await runServerSlashCommand(bot, `/give ${botName} minecraft:ender_pearl 8`).catch(() => null);
        await new Promise(r => setTimeout(r, 150));
    }

    // 4. Алмазная кирка в Энде (чтобы бот никогда не застревал, копая end_stone/решётку голыми руками!)
    const hasGoodPick = bot.inventory.items().some(i =>
        (i?.name === 'diamond_pickaxe' || i?.name === 'netherite_pickaxe' || i?.name === 'iron_pickaxe') &&
        !isItemNearlyBroken(i, 10)
    );
    if (!hasGoodPick && hasOp) {
        await runServerSlashCommand(bot, `/give ${botName} minecraft:diamond_pickaxe 1`).catch(() => null);
        await new Promise(r => setTimeout(r, 150));
    }
}

export async function ensureDragonSword(bot) {
    const items = bot?.inventory?.items?.() || [];
    const hasSword = items.some(i => i?.name?.endsWith('_sword'));
    if (hasSword) return { ok: true, gave: false };
    const botName = bot?.username || 'HorizonBot';
    const now = Date.now();
    if (bot._horizonHasOp === false && now - (bot._lastDragonSwordTryAt || 0) < 15000) {
        return { ok: false, gave: false, noOp: true };
    }
    bot._lastDragonSwordTryAt = now;
    bot.chat?.('Ой, у меня нет меча — выдаю себе алмазный меч для эндерменов и Дракона!');
    const res = await runServerSlashCommand(bot, `/give ${botName} minecraft:diamond_sword 1`).catch(() => null);
    if (res?.ok) {
        await new Promise(r => setTimeout(r, 200));
        return { ok: true, gave: true };
    }
    return { ok: false, gave: false };
}

function isPosInsideEndCloud(bot, pos, extraMargin = 1.0) {
    if (!bot?.entities || !pos) return false;
    for (const ent of Object.values(bot.entities)) {
        if (!ent?.position || ent.name !== 'area_effect_cloud' || ent.isValid === false) continue;
        const safeR = readActualCloudDodgeRadius(ent) + extraMargin;
        const dy = Math.abs(pos.y - ent.position.y);
        const hDist = Math.hypot(pos.x - ent.position.x, pos.z - ent.position.z);
        if (dy <= 3.5 && hDist <= safeR) return true;
    }
    return false;
}

/**
 * Выдаёт себе эндер-жемчуг (если нет и есть OP) и кидает его в безопасную точку на острове
 * в 16..24 бл. прочь от погони 2+ эндерменов, затем даёт фору построить крышу 3x3!
 */
export async function escapeEndermenWithPearl(bot, threatPos) {
    if (!bot?.entity?.position || !threatPos) return { ok: false };
    const botName = bot.username || 'HorizonBot';
    let pearl = (bot.inventory?.items?.() || []).find(i => i?.name === 'ender_pearl');
    if (!pearl && bot._horizonHasOp !== false) {
        bot.chat?.('За мной гонятся эндермены — выдаю эндер-жемчуг и ухожу на дистанцию!');
        const gRes = await runServerSlashCommand(bot, `/give ${botName} minecraft:ender_pearl 8`).catch(() => null);
        if (gRes?.ok) {
            await new Promise(r => setTimeout(r, 180));
            pearl = (bot.inventory?.items?.() || []).find(i => i?.name === 'ender_pearl');
        }
    }
    if (!pearl) return { ok: false, noPearl: true };

    const pos = bot.entity.position;
    const dodge = computeEndSafeDodgeVector(bot, threatPos) || new Vec3(-pos.x, 0, -pos.z).normalize();
    // Ищем точку на острове (в пределах 34 бл. от (0,0)) на дистанции 16..24 бл. по вектору отхода
    let chosenTarget = null;
    for (const dist of [20, 16, 24, 14]) {
        const tx = pos.x + dodge.x * dist;
        const tz = pos.z + dodge.z * dist;
        if (Math.hypot(tx, tz) > 36) continue;
        let groundY = Math.floor(pos.y);
        if (typeof bot.blockAt === 'function') {
            let foundFloor = false;
            for (let y = Math.floor(pos.y) + 4; y >= Math.floor(pos.y) - 6; y--) {
                const b = bot.blockAt(new Vec3(Math.floor(tx), y, Math.floor(tz)));
                if (b && b.boundingBox === 'block') {
                    groundY = y + 1;
                    foundFloor = true;
                    break;
                }
            }
            if (!foundFloor) continue;
        }
        const cand = new Vec3(tx, groundY, tz);
        if (isPosInsideEndCloud(bot, cand, 1.5)) continue;
        const sol = solveEnderPearlPitch(pos, cand, bot);
        if (sol) {
            chosenTarget = { cand, sol };
            break;
        }
    }
    if (!chosenTarget) return { ok: false, noArc: true };

    try {
        await bot.equip?.(pearl, 'hand');
        await bot.look?.(chosenTarget.sol.yaw, chosenTarget.sol.pitch, true);
        await new Promise(r => setTimeout(r, 55));
        bot.activateItem?.();
        await new Promise(r => setTimeout(r, 60));
        bot.deactivateItem?.();
        bot._lastPearlEscapeAt = Date.now();
        return { ok: true, target: chosenTarget.cand };
    } catch {
        return { ok: false };
    }
}

/**
 * Строит над ботом реальный потолок 3x3 на высоте 2 блока (base.y + 2), чтобы эндермены (2.9 бл.)
 * не могли достать бота. Возвращает ok:true ТОЛЬКО если реально стоит крыша над головой (>=5 блоков на dy=2).
 */
export async function buildEndermanRoofShelter(bot) {
    if (!bot?.entity?.position) return { ok: false, placed: 0 };
    const base = bot.entity.position.floored();
    // Не строим убежище прямо внутри облака дыхания дракона!
    if (isPosInsideEndCloud(bot, base, 1.5)) {
        return { ok: false, placed: 0, abortedByCloud: true };
    }

    const botName = bot?.username || 'HorizonBot';
    const findBlock = () => (bot.inventory?.items?.() || []).find(i => BUILDING_BLOCKS.has(i.name) && (i.count || 0) > 0);
    let totalBlocks = (bot.inventory?.items?.() || [])
        .filter(i => BUILDING_BLOCKS.has(i.name))
        .reduce((acc, i) => acc + (Number(i.count) || 0), 0);
    if (totalBlocks < 12 && bot._horizonHasOp !== false) {
        const gRes = await runServerSlashCommand(bot, `/give ${botName} minecraft:cobblestone 32`).catch(() => null);
        if (gRes?.ok) {
            await new Promise(r => setTimeout(r, 200));
        }
    }

    bot.pathfinder?.setGoal?.(null);
    for (const k of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) {
        bot.setControlState?.(k, false);
    }

    const placedPos = [];
    const tryPlace = async (targetPos) => {
        if (bot.interrupt_code || isPosInsideEndCloud(bot, bot.entity.position, 0.5)) return false;
        const cur = bot.blockAt?.(targetPos);
        if (cur && cur.boundingBox === 'block') return true;
        const item = findBlock();
        if (!item) return false;
        const eye = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
        const dirs = [
            [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0], [0, 1, 0],
        ];
        const candidates = [];
        for (const [fx, fy, fz] of dirs) {
            const refPos = targetPos.offset(fx, fy, fz);
            const ref = bot.blockAt?.(refPos);
            if (!ref || ref.boundingBox !== 'block') continue;
            const face = new Vec3(-fx, -fy, -fz);
            const hit = refPos.offset(0.5 + face.x * 0.5, 0.5 + face.y * 0.5, 0.5 + face.z * 0.5);
            const dot = (eye.x - hit.x) * face.x + (eye.y - hit.y) * face.y + (eye.z - hit.z) * face.z;
            candidates.push({ ref, refPos, face, hit, dot });
        }
        // Сначала пробуем грани, обращённые к глазам бота (back-face culling!)
        candidates.sort((a, b) => b.dot - a.dot);

        for (const c of candidates) {
            try {
                await bot.equip?.(item, 'hand');
                await bot.lookAt?.(c.hit, true);
                const pr = await Promise.race([
                    Promise.resolve(bot.placeBlock?.(c.ref, c.face)),
                    new Promise(r => setTimeout(() => r('__TIMEOUT__'), 700)),
                ]);
                if (pr === '__TIMEOUT__') continue;
                const after = bot.blockAt?.(targetPos);
                if (!after || after.boundingBox === 'block') {
                    placedPos.push(targetPos.clone());
                    return true;
                }
            } catch {
                // try next face
            }
        }
        return false;
    };

    // 1. Выбираем лучшую из 4 сторон для опорного столба (где есть земля на dy=-1/-2, работает даже на склонах!)
    const pillarSides = [[2, 0], [-2, 0], [0, 2], [0, -2]];
    let chosenSide = pillarSides[0];
    for (const [px, pz] of pillarSides) {
        const floor1 = bot.blockAt?.(base.offset(px, -1, pz));
        if (floor1 && floor1.boundingBox === 'block') {
            chosenSide = [px, pz];
            break;
        }
    }
    const [px, pz] = chosenSide;
    // Если под столбом ступенька вниз (dy=-1 пустой, а dy=-2 твёрдый) — сначала заполняем dy=-1!
    await tryPlace(base.offset(px, -1, pz));
    await tryPlace(base.offset(px, 0, pz));
    await tryPlace(base.offset(px, 1, pz));
    await tryPlace(base.offset(px, 2, pz));

    // 2. Крыша 3x3 на высоте dy = 2: начинаем строго от клетки, смежной со столбом!
    const roofOrder = [];
    for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
            roofOrder.push([dx, dz]);
        }
    }
    roofOrder.sort((a, b) =>
        (Math.abs(a[0] - px) + Math.abs(a[1] - pz)) - (Math.abs(b[0] - px) + Math.abs(b[1] - pz))
    );
    for (let pass = 0; pass < 2; pass++) {
        if (isPosInsideEndCloud(bot, bot.entity.position, 0.5)) {
            return { ok: false, placed: placedPos.length, abortedByCloud: true };
        }
        for (const [dx, dz] of roofOrder) {
            await tryPlace(base.offset(dx, 2, dz));
        }
    }

    // Проверяем РЕАЛЬНУЮ целостность крыши над головой (а НЕ 3 блока столба!)
    const centerBlock = bot.blockAt?.(base.offset(0, 2, 0));
    const hasCenterOverhead = Boolean(centerBlock && centerBlock.boundingBox === 'block');
    let roofCount = 0;
    for (const [dx, dz] of roofOrder) {
        const rb = bot.blockAt?.(base.offset(dx, 2, dz));
        if (rb && rb.boundingBox === 'block') roofCount++;
    }

    if (hasCenterOverhead && roofCount >= 5) {
        bot._horizonEndRoof = { center: base.clone(), blocks: placedPos, createdAt: Date.now() };
        return { ok: true, placed: placedPos.length, roofCount, center: base.clone() };
    }
    bot._horizonEndRoof = null;
    return { ok: false, placed: placedPos.length, roofCount };
}

export async function fightDragonSmart(bot, opts = {}) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }

    if (opts.continuous) {
        const prevCombatBusy = Boolean(bot._horizonCombatBusy);
        bot._horizonCombatBusy = true;
        try {
        const startedAt = Date.now();
        const maxMs = Math.max(15000, Number(opts.maxDurationMs) || 180000);
        const nowInit = Date.now();
        if (!bot._horizonDragonStats || nowInit - (bot._horizonDragonStats.updatedAt || 0) > 300_000) {
            bot._horizonDragonStats = { botCrystals: 0, playerCrystals: 0, countedIds: new Set(), shotIds: new Map(), updatedAt: nowInit };
        }
        const stats = bot._horizonDragonStats;
        let dragonShots = 0;
        let meleeHits = 0;
        let lastCrystalReport = -1;
        let cagedReported = false;
        let prevCrystalIds = new Set(
            Object.values(bot.entities || {})
                .filter(e => e?.position && e.name === 'end_crystal' && e.isValid !== false)
                .map(e => e.id)
        );
        while (!bot.interrupt_code && Date.now() - startedAt < maxMs) {
            stats.updatedAt = Date.now();
            const cagedMap = bot._horizonCagedCrystals || (bot._horizonCagedCrystals = new Map());
            const allCrystals = Object.values(bot.entities || {})
                .filter(e => e?.position && e.name === 'end_crystal' && e.isValid !== false);
            const curIds = new Set(allCrystals.map(e => e.id));

            // Отслеживаем исчезнувшие кристаллы: сбил бот (с учётом задержки полёта стрелы) или сломал хозяин (клетка/помощь)!
            let helperBrokeNow = 0;
            let helperBrokeCaged = false;
            for (const oldId of prevCrystalIds) {
                if (curIds.has(oldId) || stats.countedIds.has(oldId)) continue;
                stats.countedIds.add(oldId);
                const shotAt = stats.shotIds.get(oldId) || 0;
                if (shotAt > 0 && Date.now() - shotAt <= 6000) {
                    stats.botCrystals++;
                } else {
                    stats.playerCrystals++;
                    helperBrokeNow++;
                    if ((cagedMap.get(oldId) || 0) >= 2) helperBrokeCaged = true;
                }
                cagedMap.delete(oldId);
            }
            prevCrystalIds = curIds;
            if (helperBrokeNow > 0) {
                const remainCrystals = allCrystals.length;
                if (helperBrokeCaged && remainCrystals === 0) {
                    bot.chat?.('Спасибо, хозяин, что сломал кристаллы за решёткой! Теперь Дракон не лечится — добиваю его!');
                } else if (helperBrokeCaged) {
                    bot.chat?.(`Спасибо, хозяин, что сломал кристалл в клетке! Осталось кристаллов: ${remainCrystals}.`);
                } else {
                    bot.chat?.('Спасибо за помощь с кристаллом, хозяин!');
                }
            }

            // Классифицируем кристаллы ТОЧНО по реальным блокам iron_bars (а не по случайным промахам!)
            for (const c of allCrystals) {
                if (isCrystalInIronCage(bot, c)) {
                    cagedMap.set(c.id, 2);
                } else if (cagedMap.has(c.id)) {
                    // Если клетку сломали — снова открытый!
                    cagedMap.delete(c.id);
                }
            }
            const curCrystals = allCrystals.filter(e => (cagedMap.get(e.id) || 0) < 2);
            const cagedCountNow = allCrystals.length - curCrystals.length;
            if (curCrystals.length !== lastCrystalReport && curCrystals.length > 0) {
                lastCrystalReport = curCrystals.length;
                const cagedNote = cagedCountNow > 0 ? ` (ещё ${cagedCountNow} в клетке)` : '';
                bot.chat?.(`Анализ Энда: осталось открытых кристаллов — ${curCrystals.length} шт${cagedNote}. Сбиваю их луком!`);
            } else if (curCrystals.length === 0 && cagedCountNow > 0 && !cagedReported) {
                cagedReported = true;
                bot.chat?.(`Остались только кристаллы за железной решёткой (${cagedCountNow} шт.) — сломай их сверху, хозяин, а я пока бью Дракона!`);
            }
            await ensureDragonCombatKit(bot);
            await ensureDragonBowAndArrows(bot);
            await ensureDragonSword(bot);
            const step = await fightDragonSmart(bot, { ...opts, continuous: false, allowWalk: true });
            if (process.env.HORIZON_DRAGON_DEBUG) {
                const dNow = Object.values(bot.entities || {}).find(e => e?.position && e.name === 'ender_dragon' && e.isValid !== false);
                const dHp = dNow ? (dNow.metadata?.[9] ?? '?') : 'none';
                const dPhase = dNow ? (dNow.metadata?.[16] ?? '?') : '-';
                const dDist = dNow && bot.entity?.position ? bot.entity.position.distanceTo(dNow.position).toFixed(1) : '-';
                console.log(`[DragonDebug] action=${step?.action || 'none'} botHP=${Number(bot.health ?? -1).toFixed(1)} dragonHP=${dHp} phase=${dPhase} dist=${dDist} msg=${step?.message || ''}`);
            }
            if (step?.action === 'destroy_crystal') {
                if (step.crystalId != null) stats.shotIds.set(step.crystalId, Date.now());
                if (step.destroyed && (step.crystalId == null || !stats.countedIds.has(step.crystalId))) {
                    if (step.crystalId != null) stats.countedIds.add(step.crystalId);
                    stats.botCrystals++;
                }
            }
            if (step?.action === 'shoot_flying_dragon') dragonShots++;
            if (step?.action === 'melee_perched' || step?.action === 'fight_aggro_enderman') meleeHits++;
            const dragonAlive = Object.values(bot.entities || {})
                .some(e => e?.position && e.name === 'ender_dragon' && e.isValid !== false);
            if (!dragonAlive && curCrystals.length === 0) {
                const totalCrystals = stats.botCrystals + stats.playerCrystals;
                if (totalCrystals === 0 && dragonShots === 0 && meleeHits === 0) {
                    const inEnd = getDimensionName(bot).includes('end');
                    if (inEnd && Date.now() - startedAt < 4000) {
                        await new Promise(r => setTimeout(r, 250));
                        continue;
                    }
                    return makeSkillResult({
                        ok: false,
                        code: SKILL_CODES.NOT_FOUND,
                        message: 'Дракон Края и открытые кристаллы не обнаружены поблизости.',
                    });
                }
                const summaryParts = [];
                if (stats.botCrystals > 0) summaryParts.push(`сбил кристаллов: ${stats.botCrystals}`);
                if (dragonShots > 0) summaryParts.push(`выстрелов: ${dragonShots}`);
                if (meleeHits > 0) summaryParts.push(`ударов мечом: ${meleeHits}`);
                const thanks = stats.playerCrystals > 0
                    ? ` Спасибо за помощь с кристаллами (${stats.playerCrystals} шт.), хозяин!`
                    : '';
                bot._horizonDragonStats = null;
                return makeSkillResult({
                    ok: true,
                    code: SKILL_CODES.OK,
                    botCrystals: stats.botCrystals,
                    playerCrystals: stats.playerCrystals,
                    dragonShots,
                    meleeHits,
                    message: `Дракон Края повержен!${summaryParts.length ? ` (${summaryParts.join(', ')}).` : ''}${thanks}`,
                });
            }
            const fastStep = ['dodge_fireball', 'dodge_cloud', 'fight_aggro_enderman', 'melee_perched', 'enderman_roof_built', 'enderman_roof_exit', 'eat_heal'].includes(step?.action);
            await new Promise(r => setTimeout(r, fastStep ? 50 : 180));
        }
        const totalAct = stats.botCrystals + dragonShots + meleeHits;
        return makeSkillResult({
            ok: totalAct > 0,
            code: SKILL_CODES.OK,
            message: `Бой с Драконом приостановлен (кристаллов: ${stats.botCrystals}, выстрелов: ${dragonShots}, ударов мечом: ${meleeHits}).`,
        });
        } finally {
            bot._horizonCombatBusy = prevCombatBusy;
        }
    }

    const actionsTaken = [];

    // 1. Защита от взгляда эндерменов: надеть carved_pumpkin если есть
    const pumpkin = (bot.inventory?.items?.() || []).find(i => i.name === 'carved_pumpkin');
    if (pumpkin && bot.inventory?.slots?.[5]?.name !== 'carved_pumpkin') {
        try {
            await bot.equip?.(pumpkin, 'head');
            actionsTaken.push('equipped_pumpkin');
        } catch {
            // ignore
        }
    }

    // 2. Уклонение от летящего dragon_fireball (и по предиктору снарядов, и напрямую по сущности)
    const directFireball = Object.values(bot.entities || {}).find(e =>
        e?.position && e.name === 'dragon_fireball' && e.isValid !== false &&
        bot.entity.position.distanceTo(e.position) <= 18
    );
    const projThreat = detectIncomingProjectileThreat(bot, 24) || (directFireball ? { entity: directFireball } : null);
    if (projThreat) {
        const hazPos = projThreat.entity?.position || bot.entity.position.offset(1, 0, 0);
        const dodge = computeEndSafeDodgeVector(bot, hazPos);
        if (dodge) {
            await sprintDodgeEndHazard(bot, dodge, hazPos, 520);
            actionsTaken.push('dodged_fireball');
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                action: 'dodge_fireball',
                dodgeDir: dodge,
                actionsTaken,
                message: 'Уклоняюсь от огненного шара Дракона!',
            });
        }
    }

    // 3. Уклонение от облаков дыхания area_effect_cloud (по dragon.rs:2592 стартовый радиус 5.0 бл., высота 0.5)
    // Если дракон плюнул в построенный домик — немедленно бросаем этот домик (иначе бот вернётся обратно в плевок!)
    if (bot._horizonEndRoof?.center) {
        const rc = bot._horizonEndRoof.center;
        const roofCenterBlk = bot.blockAt?.(rc.offset(0, 2, 0));
        const roofBroken = Boolean(roofCenterBlk && roofCenterBlk.boundingBox !== 'block');
        if (roofBroken || isPosInsideEndCloud(bot, rc, 1.0)) {
            bot._horizonEndRoof = null;
        }
    }
    for (const ent of Object.values(bot.entities || {})) {
        if (!ent?.position || ent.isValid === false || ent.name !== 'area_effect_cloud') continue;
        const safeRadius = readActualCloudDodgeRadius(ent);
        const dy = Math.abs(bot.entity.position.y - ent.position.y);
        const hDist = Math.hypot(bot.entity.position.x - ent.position.x, bot.entity.position.z - ent.position.z);
        if (dy <= 3.5 && hDist <= safeRadius) {
            if (bot._horizonEndRoof) bot._horizonEndRoof = null;
            const dodge = computeEndSafeDodgeVector(bot, ent.position);
            if (dodge) {
                await sprintDodgeEndHazard(bot, dodge, ent.position, 550);
            }
            actionsTaken.push('dodged_cloud');
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                action: 'dodge_cloud',
                safeRadius,
                dodgeDir: dodge,
                actionsTaken,
                message: `Отхожу от облака дыхания Дракона (радиус ${safeRadius.toFixed(1)} бл.)!`,
            });
        }
    }

    // 3b. Авто-хил едой в бою с Драконом: СНАЧАЛА отбегаем от облаков/дракона на безопасное место, ПОТОМ едим!
    if (typeof bot.health === 'number' && bot.health <= 14 && (opts.allowWalk || bot.health <= 8)) {
        const nearDragonHeal = Object.values(bot.entities || {}).find(e =>
            e?.position && e.name === 'ender_dragon' && e.isValid !== false &&
            bot.entity.position.distanceTo(e.position) <= 8.5
        );
        if (opts.allowWalk && (isPosInsideEndCloud(bot, bot.entity.position, 1.5) || nearDragonHeal)) {
            const awayFrom = nearDragonHeal?.position || new Vec3(0, bot.entity.position.y, 0);
            const dodgeHeal = computeEndSafeDodgeVector(bot, awayFrom);
            if (dodgeHeal) {
                await sprintDodgeEndHazard(bot, dodgeHeal, awayFrom, 650);
            }
        }
        const ate = await eatBestFood(bot, { silent: true }).catch(() => false);
        if (ate) {
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                action: 'eat_heal',
                message: 'Отбежал в безопасное место и подлечился едой во время боя с Драконом.',
            });
        }
    }

    // 3c. Заагренные эндермены (когда дракон сел — отвлекаемся только на тех, кто в упор <= 5.0 бл.!)
    // Порог постройки потолка 3x3: >= 3 заагренных эндерменов; стоим строго под потолком пока все не убиты!
    const dragonEntEarly = Object.values(bot.entities || {}).find(e => e?.position && e.name === 'ender_dragon' && e.isValid !== false);
    const dragonSittingNow = Boolean(dragonEntEarly && isDragonPerched(dragonEntEarly));
    const aggroEndermen = findAggroEndermen(bot, bot._horizonEndRoof ? 22 : (dragonSittingNow ? 5.0 : 14));
    if (aggroEndermen.length > 0) {
        await ensureDragonSword(bot);
        await equipBestWeapon(bot, { preferSword: true }).catch(() => {});

        // Если заагрено >= 2 эндерменов и потолка ещё нет:
        // 1) Если они вплотную (<= 7 бл.) — сначала отрываемся эндер-жемчугом (выдаём себе, если нет!),
        // 2) Затем строим ровную крышу 3x3 в 2 блока и спокойно добиваем их мечом!
        const nowRoofTry = Date.now();
        const closestEmDist = bot.entity.position.distanceTo(aggroEndermen[0].position);
        if (aggroEndermen.length >= 2 && !bot._horizonEndRoof) {
            if (closestEmDist <= 7.0 && nowRoofTry - (bot._lastPearlEscapeAt || 0) >= 8000 && opts.allowWalk) {
                const pearlEsc = await escapeEndermenWithPearl(bot, aggroEndermen[0].position);
                if (pearlEsc.ok) {
                    await new Promise(r => setTimeout(r, 650)); // ждём приземления жемчуга
                    const roofAfterPearl = await buildEndermanRoofShelter(bot);
                    if (roofAfterPearl.ok) {
                        bot.chat?.(`Ушёл жемчугом от ${aggroEndermen.length} эндерменов и построил потолок 2 блока (${roofAfterPearl.roofCount}/9) — добиваю их мечом!`);
                        return makeSkillResult({
                            ok: true,
                            code: SKILL_CODES.OK,
                            action: 'enderman_pearl_and_roof',
                            pearlEscaped: true,
                            roofCount: roofAfterPearl.roofCount,
                            aggroCount: aggroEndermen.length,
                            message: `Ушёл эндер-жемчугом от ${aggroEndermen.length} эндерменов и построил потолок 2 блока!`,
                        });
                    }
                    return makeSkillResult({
                        ok: true,
                        code: SKILL_CODES.OK,
                        action: 'enderman_pearl_escape',
                        pearlEscaped: true,
                        aggroCount: aggroEndermen.length,
                        message: `Отбросился эндер-жемчугом от ${aggroEndermen.length} эндерменов!`,
                    });
                }
            }
            if (nowRoofTry - (bot._lastEndRoofFailAt || 0) >= 6000) {
                const roof = await buildEndermanRoofShelter(bot);
                if (roof.ok) {
                    bot.chat?.(`На меня заагрились ${aggroEndermen.length} эндерменов — построил потолок высотой 2 блока (${roof.roofCount}/9), стою внутри и убиваю их мечом!`);
                    return makeSkillResult({
                        ok: true,
                        code: SKILL_CODES.OK,
                        action: 'enderman_roof_built',
                        roofPlaced: roof.placed,
                        roofCount: roof.roofCount,
                        aggroCount: aggroEndermen.length,
                        message: `Построил потолок 2 блока над собой (${roof.roofCount}/9 кл.) от ${aggroEndermen.length} эндерменов!`,
                    });
                }
                bot._lastEndRoofFailAt = nowRoofTry;
            }
        }

        const em = aggroEndermen[0];
        const underRoof = Boolean(bot._horizonEndRoof);
        if (underRoof && bot._horizonEndRoof?.center) {
            // Строго держимся в центре своего потолка 3x3, не выбегаем наружу!
            const roofC = bot._horizonEndRoof.center;
            const distFromRoof = Math.hypot(bot.entity.position.x - (roofC.x + 0.5), bot.entity.position.z - (roofC.z + 0.5));
            if (opts.allowWalk && distFromRoof > 1.1) {
                await walkToNear(bot, roofC, 0.6, 1500).catch(() => {});
            }
            bot.pathfinder?.setGoal?.(null);
            for (const k of ['forward', 'back', 'left', 'right', 'sprint', 'jump']) {
                bot.setControlState?.(k, false);
            }
        } else if (opts.allowWalk && bot.entity.position.distanceTo(em.position) > 2.8) {
            await walkToNear(bot, em.position, 2.0, 1800).catch(() => {});
        }

        const liveEmDist = bot.entity.position.distanceTo(em.position);
        const maxMeleeReach = underRoof ? 3.35 : 3.15;
        if (liveEmDist <= maxMeleeReach) {
            // Соблюдаем полный кулдаун меча 640 мс (НИКАКОГО спама слабыми кликами!)
            const nowEm = Date.now();
            const lastEmHit = bot._lastEndermanHitAt || 0;
            if (opts.allowWalk && nowEm - lastEmHit < 640) {
                await new Promise(r => setTimeout(r, Math.max(40, 640 - (nowEm - lastEmHit))));
            }
            try {
                await bot.lookAt?.(em.position.offset(0, 0.9, 0), true);
                if (!underRoof && opts.allowWalk && bot.entity.onGround && typeof bot.setControlState === 'function') {
                    // Настоящий критический удар в падении на открытом пространстве!
                    bot.setControlState('sprint', false);
                    bot.setControlState('jump', true);
                    await new Promise(r => setTimeout(r, 70));
                    bot.setControlState('jump', false);
                    const fallDeadline = Date.now() + 420;
                    while (Date.now() < fallDeadline && !bot.interrupt_code) {
                        if (!bot.entity.onGround && Number(bot.entity.velocity?.y ?? 0) < -0.05) break;
                        await new Promise(r => setTimeout(r, 30));
                    }
                    await bot.lookAt?.(em.position.offset(0, 0.9, 0), true);
                }
                // Перепроверяем после КД/прыжка: не телепортировался ли эндермен из зоны досягаемости 3.0 бл.!
                if (bot.entities?.[em.id] && em.isValid !== false &&
                    bot.entity.position.distanceTo(em.position) <= maxMeleeReach + 0.15) {
                    await bot.attack?.(em);
                    bot._lastEndermanHitAt = Date.now();
                }
            } catch { /* ignore */ }
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                action: 'fight_aggro_enderman',
                usedMelee: true,
                underRoof,
                bowBlocked: true,
                message: underRoof
                    ? 'Бью заагренного эндермена заряженным мечом из-под потолка 2 блока!'
                    : 'Атакую заагренного эндермена критическим ударом меча!',
            });
        }
        if (underRoof) {
            try { await bot.lookAt?.(em.position.offset(0, 0.7, 0), true); } catch { /* ignore */ }
            await new Promise(r => setTimeout(r, 150));
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                action: 'fight_aggro_enderman',
                usedMelee: true,
                underRoof: true,
                bowBlocked: true,
                message: 'Стою под потолком 2 блока, жду подхода заагренных эндерменов.',
            });
        }
    } else if (bot._horizonEndRoof) {
        // Все заагренные эндермены убиты — выходим из-под потолка и продолжаем бой!
        const roofCenter = bot._horizonEndRoof.center;
        bot._horizonEndRoof = null;
        bot.chat?.('Разобрался с заагренными эндерменами под потолком — выхожу и продолжаю бой!');
        if (opts.allowWalk && roofCenter) {
            await walkToNear(bot, roofCenter.offset(3, 0, 0), 1.5, 2500).catch(() => {});
        }
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            action: 'enderman_roof_exit',
            message: 'Вышел из-под потолка после победы над эндерменами и продолжаю бой.',
        });
    }

    // 4. Кристаллы Края: точная проверка железной клетки (iron_bars) + перепозиционирование для открытых на высоких башнях!
    const cagedBlacklist = bot._horizonCagedCrystals || (bot._horizonCagedCrystals = new Map());
    const allCrystalsStep = Object.values(bot.entities || {})
        .filter(e => e?.position && e.name === 'end_crystal' && e.isValid !== false);
    const crystals = allCrystalsStep
        .filter(e => (cagedBlacklist.get(e.id) || 0) < 2)
        .sort((a, b) => bot.entity.position.distanceTo(a.position) - bot.entity.position.distanceTo(b.position));

    if (crystals.length > 0 && !opts.skipCrystals) {
        const target = crystals[0];
        const targetCenter = target.position.offset(0, 1.4, 0);
        if (isCrystalInIronCage(bot, target)) {
            cagedBlacklist.set(target.id, 2);
            const nextOpen = crystals.slice(1).find(c => !isCrystalInIronCage(bot, c));
            if (nextOpen) {
                actionsTaken.push('switched_open_crystal');
                return makeSkillResult({
                    ok: true,
                    code: SKILL_CODES.OK,
                    action: 'switch_crystal',
                    skippedCrystalId: target.id,
                    nextCrystalId: nextOpen.id,
                    actionsTaken,
                    message: 'Кристалл за железной решёткой — пропускаю его и бью открытый кристалл!',
                });
            }
        } else {
            // Для открытого кристалла проверяем РЕАЛЬНУЮ ПАРАБОЛУ стрелы (а не прямой луч, который всегда режет край высокой башни!)
            const arcCheck = solveArrowBallistics(bot.entity.position, targetCenter, {
                bot,
                weaponName: 'bow',
                chargeTicks: 20,
                preferClearArc: true,
            });
            const repoMap = bot._horizonCrystalRepoTries || (bot._horizonCrystalRepoTries = new Map());
            const repoTries = repoMap.get(target.id) || 0;
            if (arcCheck?.ceilingBlocked) {
                const visibleOther = crystals.slice(1).find(c => {
                    if (isCrystalInIronCage(bot, c)) return false;
                    const a = solveArrowBallistics(bot.entity.position, c.position.offset(0, 1.4, 0), {
                        bot, weaponName: 'bow', chargeTicks: 20, preferClearArc: true,
                    });
                    return a && !a.ceilingBlocked;
                });
                if (visibleOther) {
                    const cResAlt = await destroyEndCrystalSafe(bot, 95, { targetEntity: visibleOther, excludeIds: cagedBlacklist });
                    if (cResAlt?.ok) {
                        const distAlt = bot.entity.position.distanceTo(visibleOther.position);
                        if (opts.allowWalk) {
                            const waitAlt = Math.min(1350, Math.max(450, Math.round((distAlt / 3.0) * 55)));
                            await new Promise(r => setTimeout(r, waitAlt));
                        }
                        const destroyedAlt = !bot.entities?.[visibleOther.id] || bot.entities[visibleOther.id]?.isValid === false;
                        actionsTaken.push('destroyed_crystal');
                        return makeSkillResult({
                            ok: true,
                            code: SKILL_CODES.OK,
                            action: 'destroy_crystal',
                            crystalId: visibleOther.id,
                            destroyed: destroyedAlt,
                            actionsTaken,
                            message: cResAlt.message,
                        });
                    }
                }
                // Отходим к оптимальной дистанции (28..34 бл. к центру острова) МАКСИМУМ 2 раза — без бесконечного пинг-понга!
                if (opts.allowWalk && repoTries < 2) {
                    repoMap.set(target.id, repoTries + 1);
                    const toCenterX = -target.position.x;
                    const toCenterZ = -target.position.z;
                    const cLen = Math.hypot(toCenterX, toCenterZ) || 1;
                    const desiredDist = 28 + repoTries * 6;
                    const desiredPt = new Vec3(
                        target.position.x + (toCenterX / cLen) * desiredDist,
                        bot.entity.position.y,
                        target.position.z + (toCenterZ / cLen) * desiredDist,
                    );
                    await walkToNear(bot, desiredPt, 2.5, 2200).catch(() => {});
                    return makeSkillResult({
                        ok: true,
                        code: SKILL_CODES.OK,
                        action: 'reposition_crystal_los',
                        targetCrystalId: target.id,
                        message: 'Открытый кристалл закрыт башней — отхожу на чистую дистанцию для выстрела по дуге!',
                    });
                }
            }
        }
        if ((cagedBlacklist.get(target.id) || 0) < 2) {
            const cRes = await destroyEndCrystalSafe(bot, 95, { targetEntity: target, excludeIds: cagedBlacklist });
            if (cRes?.caged) {
                cagedBlacklist.set(target.id, 2);
            } else if (cRes?.ok) {
                const distToCrystal = bot.entity.position.distanceTo(target.position);
                if (opts.allowWalk) {
                    const flightWait = Math.min(1350, Math.max(450, Math.round((distToCrystal / 3.0) * 55)));
                    await new Promise(r => setTimeout(r, flightWait));
                }
                const destroyed = !bot.entities?.[target.id] || bot.entities[target.id]?.isValid === false;
                if (destroyed) {
                    bot._horizonCrystalRepoTries?.delete?.(target.id);
                } else if (isCrystalInIronCage(bot, target)) {
                    cagedBlacklist.set(target.id, 2);
                } else if (opts.allowWalk) {
                    // После промаха делаем ровно 1 плавный отход на 5 бл. ближе к центру (а не беготню влево-вправо!)
                    const toCenterX = -bot.entity.position.x;
                    const toCenterZ = -bot.entity.position.z;
                    const cLen = Math.hypot(toCenterX, toCenterZ) || 1;
                    const backPt = new Vec3(
                        bot.entity.position.x + (toCenterX / cLen) * 5,
                        bot.entity.position.y,
                        bot.entity.position.z + (toCenterZ / cLen) * 5,
                    );
                    await walkToNear(bot, backPt, 1.5, 1400).catch(() => {});
                }
                actionsTaken.push('destroyed_crystal');
                return makeSkillResult({
                    ok: true,
                    code: SKILL_CODES.OK,
                    action: 'destroy_crystal',
                    crystalId: target.id,
                    destroyed,
                    actionsTaken,
                    message: cRes.message,
                });
            }
        }
    }

    // 5. Сам Дракон Края (фаза perched -> меч у внутреннего края фонтана, НИКОГДА не лук!)
    const dragon = Object.values(bot.entities || {}).find(e => e?.position && e.name === 'ender_dragon' && e.isValid !== false);
    if (dragon) {
        const perched = isDragonPerched(dragon);
        if (perched) {
            const phase = dragon.metadata?.[16];
            // Проверка: если стоим прямо перед головой дракона во время Flaming (5) / Attacking (7) -> отскок за спину!
            const partsNow = computeDragonParts(dragon);
            const headPart = partsNow[0];
            if (headPart && (phase === 5 || phase === 7) && bot.entity.position.distanceTo(headPart.pos) < 5.0) {
                const awayHead = computeEndSafeDodgeVector(bot, headPart.pos);
                if (awayHead && typeof bot.setControlState === 'function') {
                    await safeCombatMove(bot, { dx: awayHead.x, dz: awayHead.z, yaw: Math.atan2(-awayHead.x, -awayHead.z) }, 420, null, { sprint: true }).catch(() => {});
                }
            }

            // По dragon.rs:2574 дыхание спавнится на +2.5 бл. перед головой — встаём ТОЛЬКО на чистый блок вне облаков!
            const safeStand = getDragonSafeStandPos(bot, dragon);
            if (!safeStand) {
                // Весь фонтан залит дыханием дракона — не лезем в урон, отходим на 13 бл., лечимся и ждём взлёта/прояснения для лука!
                if (opts.allowWalk && bot.entity.position.distanceTo(dragon.position) < 12) {
                    const awayFountain = computeEndSafeDodgeVector(bot, dragon.position);
                    if (awayFountain) {
                        await sprintDodgeEndHazard(bot, awayFountain, dragon.position, 650);
                    }
                }
                if (typeof bot.health === 'number' && bot.health < 18) {
                    await eatBestFood(bot, { silent: true }).catch(() => {});
                }
                return makeSkillResult({
                    ok: true,
                    code: SKILL_CODES.OK,
                    action: 'wait_breath_clear_ranged',
                    usedMelee: false,
                    actionsTaken,
                    message: 'Вокруг Дракона всё залито дыханием — отошёл на безопасную дистанцию, лечусь и готовлю лук на взлёт!',
                });
            }
            if (opts.allowWalk && (bot.entity.position.distanceTo(dragon.position) > 4.6 || isPosInsideEndCloud(bot, bot.entity.position, 0.2))) {
                await walkToNear(bot, safeStand, 1.3, 2200).catch(() => {});
            }
            await ensureDragonSword(bot);
            await equipBestWeapon(bot, { preferSword: true }).catch(() => {});
            if (opts.allowWalk && bot.entity.position.distanceTo(dragon.position) > 6.5) {
                return makeSkillResult({
                    ok: true,
                    code: SKILL_CODES.OK,
                    action: 'approach_perched',
                    message: 'Подхожу к севшему Дракону с безопасной стороны фонтана...',
                });
            }

            // Соблюдаем КД меча (640 мс) + настоящий критический удар в падении по сидящему Дракону!
            const nowHit = Date.now();
            const lastSwordHit = bot._lastDragonSwordHitAt || 0;
            if (opts.allowWalk && nowHit - lastSwordHit < 640) {
                await new Promise(r => setTimeout(r, Math.max(40, 640 - (nowHit - lastSwordHit))));
            }

            const picked = pickBestDragonMeleePart(bot, dragon);
            const targetPart = picked?.part || null;
            if (picked && !picked.inReach && opts.allowWalk && targetPart?.center) {
                if (!isPosInsideEndCloud(bot, targetPart.center, 0.8)) {
                    await walkToNear(bot, targetPart.center, 2.8, 1200).catch(() => {});
                }
                const rePicked = pickBestDragonMeleePart(bot, dragon);
                if (rePicked && !rePicked.inReach) {
                    return makeSkillResult({
                        ok: true,
                        code: SKILL_CODES.OK,
                        action: 'approach_perched_part',
                        message: 'Подхожу ближе к голове/шее Дракона.',
                    });
                }
            }
            // КРИТИЧНО для Horizon Rust (interaction.rs:634 + residency.rs:101-105):
            // атаковать нужно суб-сущность dragon.id + 1..8 (head=+1, neck=+2, body=+3), а НЕ dragon.id!
            const attackTarget = (targetPart && dragon.id != null)
                ? { ...dragon, id: targetPart.id, position: targetPart.center }
                : dragon;
            try {
                await bot.lookAt?.((targetPart?.center || dragon.position.offset(0, 1.0, 0)), true);
                if (opts.allowWalk && bot.entity.onGround && typeof bot.setControlState === 'function') {
                    bot.setControlState('sprint', false);
                    bot.setControlState('jump', true);
                    await new Promise(r => setTimeout(r, 70));
                    bot.setControlState('jump', false);
                    const fallDeadline = Date.now() + 420;
                    while (Date.now() < fallDeadline && !bot.interrupt_code) {
                        if (!bot.entity.onGround && Number(bot.entity.velocity?.y ?? 0) < -0.05) break;
                        await new Promise(r => setTimeout(r, 30));
                    }
                    await bot.lookAt?.((targetPart?.center || dragon.position.offset(0, 1.0, 0)), true);
                }
                await bot.attack?.(attackTarget);
                bot._lastDragonSwordHitAt = Date.now();
            } catch {
                // ignore
            }
            actionsTaken.push('melee_perched_dragon');
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                action: 'melee_perched',
                usedMelee: true,
                targetPartId: attackTarget.id,
                targetPartName: targetPart?.name || 'dragon',
                actionsTaken,
                message: `Дракон сел на фонтан — бью мечом по ${targetPart?.name || 'телу'} (id=${attackTarget.id}) с безопасной стороны!`,
            });
        }
        const liveEyeDragon = bot.entity.position.offset(0, bot.entity.eyeHeight ?? 1.62, 0);
        const dragonClear = hasClearSightBetween(bot, liveEyeDragon, dragon.position.offset(0, 1.5, 0));
        if (!dragonClear) {
            if (opts.allowWalk && Math.hypot(bot.entity.position.x, bot.entity.position.z) > 12) {
                await walkToNear(bot, new Vec3(0, bot.entity.position.y, 0), 8.0, 2000).catch(() => {});
            }
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                action: 'reposition_dragon_los',
                usedMelee: false,
                actionsTaken,
                message: 'Дракон за обсидиановой башней — не стреляю в стену, жду чистого обзора!',
            });
        }
        const shot = await shootBallisticAtTarget(bot, dragon);
        if (shot) {
            actionsTaken.push('shot_flying_dragon');
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                action: 'shoot_flying_dragon',
                usedMelee: false,
                actionsTaken,
                message: 'Выстрелил по летящему Дракону Края с баллистическим упреждением!',
            });
        }
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            action: 'track_flying_dragon',
            usedMelee: false,
            actionsTaken,
            message: 'Слежу за полётом Дракона Края и готовлюсь к фазе фонтана.',
        });
    }

    // 6. Проверка эндермена: никогда не стрелять из лука, смотреть вниз
    const enderman = Object.values(bot.entities || {}).find(e =>
        e?.position && e.name === 'enderman' && bot.entity.position.distanceTo(e.position) <= 12
    );
    if (enderman) {
        try { await bot.look?.(bot.entity.yaw || 0, -0.35, true); } catch { /* ignore */ }
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            action: 'avoid_enderman_bow',
            bowBlocked: true,
            message: 'Рядом эндермен — опустил взгляд и не использую лук (стрелы отскакивают).',
        });
    }

    return makeSkillResult({
        ok: false,
        code: SKILL_CODES.NOT_FOUND,
        message: 'Дракон Края и кристаллы не обнаружены поблизости.',
    });
}

/**
 * Рассчитывает угол броска эндер-жемчуга (v0=1.5, gravity=0.03, drag=0.99) до целевой точки.
 */
export function solveEnderPearlPitch(fromPos, targetPos, bot = null) {
    if (!fromPos || !targetPos) return null;
    const dx = targetPos.x - fromPos.x;
    const dz = targetPos.z - fromPos.z;
    const horiz = Math.hypot(dx, dz);
    if (horiz < 4 || horiz > 45) return null;
    const eyeY = fromPos.y + (bot?.entity?.eyeHeight ?? 1.62);
    const dy = (targetPos.y + 0.5) - eyeY;
    const yaw = Math.atan2(-dx, -dz);
    const ux = dx / horiz;
    const uz = dz / horiz;
    let bestPitch = null;
    let bestErr = Infinity;
    for (let deg = -35; deg <= 45; deg += 1) {
        const pitch = (deg * Math.PI) / 180;
        let vx = 1.5 * Math.cos(pitch);
        let vy = 1.5 * Math.sin(pitch);
        let x = 0;
        let y = 0;
        let prevX = 0;
        let prevY = 0;
        let blocked = false;
        for (let t = 0; t < 100; t++) {
            prevX = x;
            prevY = y;
            x += vx;
            y += vy;
            vx *= 0.99;
            vy = vy * 0.99 - 0.03;
            if (typeof bot?.blockAt === 'function' && x < horiz - 1.0) {
                const bx = Math.floor(fromPos.x + ux * x);
                const by = Math.floor(eyeY + y);
                const bz = Math.floor(fromPos.z + uz * x);
                const blk = bot.blockAt(new Vec3(bx, by, bz));
                if (blk && blk.boundingBox === 'block') {
                    blocked = true;
                    break;
                }
            }
            if (x >= horiz) {
                if (!blocked) {
                    const frac = Math.max(0, Math.min(1, (horiz - prevX) / Math.max(1e-6, x - prevX)));
                    const iy = prevY + (y - prevY) * frac;
                    const err = Math.abs(iy - dy);
                    if (err < bestErr) {
                        bestErr = err;
                        bestPitch = pitch;
                    }
                }
                break;
            }
        }
    }
    if (bestPitch == null || bestErr > 3.5) return null;
    return { yaw, pitch: bestPitch, horiz, err: bestErr };
}

/**
 * Переправа на другой остров в Энде:
 * 1) Если хозяин далеко (>45 бл.) — телепорт к хозяину (/tp).
 * 2) Если есть эндер-жемчуг и виден край острова в 8..42 бл. — баллистический бросок жемчуга.
 * 3) Иначе — Бедварс-строительство мостика на Shift под собой по направлению к острову/хозяину.
 */
export async function bridgeToEndIslandSmart(bot, targetOwnerName = null, opts = {}) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }
    const ownerEnt = targetOwnerName ? bot.players?.[targetOwnerName]?.entity : null;
    const targetPos = opts.targetPos || ownerEnt?.position || null;

    if (ownerEnt?.position && bot.entity.position.distanceTo(ownerEnt.position) > 45) {
        const botName = bot.username || 'HorizonBot';
        const tpRes = await runServerSlashCommand(bot, `/tp ${botName} ${targetOwnerName}`).catch(() => null);
        if (tpRes?.ok) {
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                method: 'teleport',
                message: `Ты далеко на другом острове — телепортируюсь к ${targetOwnerName}!`,
            });
        }
    }

    const pearl = (bot.inventory?.items?.() || []).find(i => i?.name === 'ender_pearl');
    if (pearl && targetPos) {
        const sol = solveEnderPearlPitch(bot.entity.position, targetPos, bot);
        const groundCheck = bot.blockAt?.(new Vec3(Math.floor(targetPos.x), Math.floor(targetPos.y) - 1, Math.floor(targetPos.z)));
        const isSafeLanding = Boolean(groundCheck && groundCheck.boundingBox === 'block');
        if (sol && isSafeLanding) {
            try {
                await bot.equip?.(pearl, 'hand');
                await bot.look?.(sol.yaw, sol.pitch, true);
                bot.activateItem?.();
                await new Promise(r => setTimeout(r, 150));
                bot.deactivateItem?.();
                return makeSkillResult({
                    ok: true,
                    code: SKILL_CODES.OK,
                    method: 'ender_pearl',
                    pitch: sol.pitch,
                    message: `Рассчитал траекторию и кинул эндер-жемчуг на остров (${Math.round(sol.horiz)} бл.)!`,
                });
            } catch {
                // fallback to bridging
            }
        }
    }

    const maxSteps = Math.max(4, Math.min(40, Number(opts.maxSteps) || 24));
    const useOwnerTarget = targetPos && bot.entity.position.distanceTo(targetPos) >= 8;
    const rawYaw = useOwnerTarget
        ? Math.atan2(-(targetPos.x - bot.entity.position.x), -(targetPos.z - bot.entity.position.z))
        : (ownerEnt?.yaw ?? bot.entity.yaw ?? 0);
    const sinY = -Math.sin(rawYaw);
    const cosY = -Math.cos(rawYaw);
    // Строго одна кардинальная ось (без диагонального faceVector, который вешает mineflayer placeBlock!)
    let stepX = 0;
    let stepZ = 0;
    if (Math.abs(sinY) >= Math.abs(cosY)) {
        stepX = sinY >= 0 ? 1 : -1;
    } else {
        stepZ = cosY >= 0 ? 1 : -1;
    }
    const bridgeYaw = Math.atan2(-stepX, -stepZ);

    let placed = 0;
    bot._horizonAllowSneak = true;
    try {
        bot.setControlState?.('sneak', true);
        for (let i = 0; i < maxSteps && !bot.interrupt_code; i++) {
            const blockItem = (bot.inventory?.items?.() || []).find(it => it && BUILDING_BLOCKS.has(it.name));
            if (!blockItem) break;
            const curFloor = bot.entity.position.floored().offset(0, -1, 0);
            const curBlk = bot.blockAt?.(curFloor);
            const baseFloor = (curBlk && curBlk.boundingBox === 'block') ? curFloor : curFloor.offset(-stepX, 0, -stepZ);
            const nextFloor = baseFloor.offset(stepX, 0, stepZ);
            const nextBlk = bot.blockAt?.(nextFloor);
            if (nextBlk && nextBlk.boundingBox === 'block') {
                if (placed > 0) break;
            } else {
                const refBlk = bot.blockAt?.(baseFloor);
                if (refBlk && refBlk.boundingBox === 'block') {
                    await bot.equip?.(blockItem, 'hand');
                    await bot.lookAt?.(baseFloor.offset(0.5 + stepX * 0.5, 0.5, 0.5 + stepZ * 0.5), true);
                    try {
                        await bot.placeBlock?.(refBlk, new Vec3(stepX, 0, stepZ));
                        placed++;
                    } catch {
                        break;
                    }
                }
            }
            // Всегда выравниваем взгляд строго по кардинальному курсу моста перед шагом на Shift
            await bot.look?.(bridgeYaw, 0.0, true);
            bot.setControlState?.('forward', true);
            await new Promise(r => setTimeout(r, 240));
            bot.setControlState?.('forward', false);
        }
    } finally {
        bot.setControlState?.('forward', false);
        await new Promise(r => setTimeout(r, 180)); // гасим инерцию до отпускания Shift над бездной
        bot.setControlState?.('sneak', false);
        bot._horizonAllowSneak = false;
    }

    if (placed === 0 && ownerEnt?.position) {
        const botName = bot.username || 'HorizonBot';
        const tpRes = await runServerSlashCommand(bot, `/tp ${botName} ${targetOwnerName}`).catch(() => null);
        if (tpRes?.ok) {
            return makeSkillResult({
                ok: true,
                code: SKILL_CODES.OK,
                method: 'teleport_fallback',
                message: `Не хватило блоков для мостика — телепортируюсь к ${targetOwnerName}!`,
            });
        }
    }

    return makeSkillResult({
        ok: placed > 0,
        code: placed > 0 ? SKILL_CODES.OK : SKILL_CODES.MISSING_INGREDIENTS,
        method: 'sneak_bridge',
        placed,
        message: placed > 0
            ? `Построил Бедварс-мостик на Shift (${placed} бл.) к острову!`
            : 'Нет строительных блоков и эндер-жемчуга для переправы на остров.',
    });
}

/**
 * Поиск evoker_fangs в радиусе 1.5 бл. для мгновенного шага в сторону.
 */
export function detectEvokerFangsNear(bot, radius = 1.5) {
    if (!bot?.entity?.position || !bot?.entities) return null;
    for (const ent of Object.values(bot.entities)) {
        if (!ent?.position || ent.name !== 'evoker_fangs') continue;
        const d = bot.entity.position.distanceTo(ent.position);
        if (d <= radius) {
            const dx = bot.entity.position.x - ent.position.x;
            const dz = bot.entity.position.z - ent.position.z;
            const len = Math.hypot(dx, dz) || 1;
            const safe = chooseSafeCombatDir(bot, dx / len, dz / len);
            const dodgeDir = safe
                ? new Vec3(safe.dx ?? safe.x ?? dx / len, 0, safe.dz ?? safe.z ?? dz / len)
                : new Vec3(dx / len, 0, dz / len);
            return { entity: ent, dist: d, dodgeDir };
        }
    }
    return null;
}

/**
 * Проверка допустимости атаки цели рейда: для vex в <= 5.0 бл. отключает фильтр hasClearSightBetween (летят сквозь стены!).
 */
export function canAttackRaidTarget(bot, mob) {
    if (!bot?.entity?.position || !mob?.position) return false;
    const dist = bot.entity.position.distanceTo(mob.position);
    if (mob.name === 'vex' && dist <= 5.0) {
        return true; // игнорируем стены для vex на подлёте!
    }
    return hasClearSightBetween(bot, bot.entity.position.offset(0, 1.5, 0), mob.position.offset(0, 0.9, 0));
}

/**
 * Защита деревни от рейда: уклонение от evoker_fangs, приоритет evoker -> vex -> witch -> ravager -> pillager -> vindicator,
 * немедленная атака vex в <= 5.0 бл. без проверки прямой видимости.
 */
export async function defendRaidSmart(bot, opts = {}) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }

    // 1. Мгновенное уклонение от evoker_fangs в радиусе 1.5 бл.
    const fangs = detectEvokerFangsNear(bot, 1.5);
    if (fangs) {
        if (fangs.dodgeDir && typeof bot.setControlState === 'function') {
            await safeCombatMove(bot, { dx: fangs.dodgeDir.x, dz: fangs.dodgeDir.z, yaw: Math.atan2(-fangs.dodgeDir.x, -fangs.dodgeDir.z) }, 220, null, { sprint: true }).catch(() => {});
        }
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            action: 'dodge_fangs',
            dodgeDir: fangs.dodgeDir,
            message: 'Мгновенно отшагиваю от челюстей вызывателя (evoker_fangs)!',
        });
    }

    // 2. Ранжируем мобов рейда через scoreHostileThreat
    const raiders = Object.values(bot.entities || {})
        .filter(e => e?.position && e.isValid !== false && RAID_MOB_NAMES.has(String(e.name || '').toLowerCase()))
        .filter(e => bot.entity.position.distanceTo(e.position) <= (opts.maxRange || 32))
        .map(mob => ({ mob, score: scoreHostileThreat(bot, mob, [], opts), canAttack: canAttackRaidTarget(bot, mob) }))
        .sort((a, b) => b.score - a.score);

    if (raiders.length === 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: 'Врагов рейда поблизости нет.',
        });
    }

    const best = raiders.find(r => r.canAttack) || raiders[0];
    await equipBestWeapon(bot, { preferSword: true }).catch(() => {});
    if (best.canAttack && bot.entity.position.distanceTo(best.mob.position) <= 5.0) {
        try {
            await bot.lookAt?.(best.mob.position.offset(0, 0.9, 0), true);
            await bot.attack?.(best.mob);
        } catch {
            // ignore
        }
    }

    return makeSkillResult({
        ok: true,
        code: SKILL_CODES.OK,
        targetName: best.mob.name,
        targetId: best.mob.id,
        attackedThroughWallVex: best.mob.name === 'vex' && best.canAttack,
        message: `Защищаю деревню от рейда: атакую приоритетную цель ${best.mob.name}!`,
    });
}

/**
 * Проверяет наличие чар Починка (mending) в 1.21.6 Data Components / componentMap, NBT и enchants.
 */
function readEnchantEntries(item) {
    if (!item) return [];
    const out = [];
    if (Array.isArray(item.enchants)) out.push(...item.enchants);
    const extractFromComp = (ench) => {
        if (!ench) return;
        const arr = Array.isArray(ench.data) ? ench.data : (Array.isArray(ench.data?.enchantments) ? ench.data.enchantments : null);
        if (arr) {
            for (const e of arr) out.push(e);
            return;
        }
        const levels = ench?.levels || ench?.data?.levels || ench;
        if (levels && typeof levels === 'object' && !Array.isArray(levels)) {
            for (const k of Object.keys(levels)) out.push({ name: k });
        }
    };
    const compMap = item.componentMap;
    if (compMap && typeof compMap.get === 'function') {
        extractFromComp(compMap.get('enchantments') || compMap.get('minecraft:enchantments'));
    }
    if (item.components) {
        if (Array.isArray(item.components)) {
            extractFromComp(item.components.find(c => c?.type === 'enchantments' || c?.name === 'enchantments' || c?.type === 'minecraft:enchantments'));
        } else if (typeof item.components === 'object') {
            extractFromComp(item.components.enchantments || item.components['minecraft:enchantments']);
        }
    }
    const nbtList = item.nbt?.value?.Enchantments?.value?.value || item.nbt?.value?.StoredEnchantments?.value?.value;
    if (Array.isArray(nbtList)) {
        for (const e of nbtList) out.push({ id: e?.id?.value || e?.id });
    }
    return out;
}

export function hasMendingEnchant(item) {
    if (!item) return false;
    const isMendingKey = (k) => String(k || '').replace(/^minecraft:/, '').toLowerCase() === 'mending';
    return readEnchantEntries(item).some(e => isMendingKey(e?.name || e?.id || e));
}

/**
 * Фильтр мусора с XP-фармилки (гнилая плоть, побитые золотые мечи, кожаная броня, незачарованные луки).
 */
export function isXpFarmTrash(item) {
    if (!item?.name) return false;
    const n = item.name;
    if (n === 'rotten_flesh' || n === 'spider_eye' || n === 'poisonous_potato') return true;
    if (readEnchantEntries(item).length > 0) return false;

    if (n === 'golden_sword' && (item.durabilityUsed ?? 0) > 0) return true;
    if (n.startsWith('leather_')) return true;
    if (n === 'bow' && (item.durabilityUsed ?? 0) > 0) return true;
    return false;
}

/**
 * Фарм опыта на месте: чистый Sweeping Edge раз в 650 мс без прыжков и без захода в камеру с мобами + сброс мусора фермы.
 */
export async function farmXpSmart(bot, opts = {}) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }
    const maxSwings = Math.max(1, Number(opts.maxSwings ?? 12));
    const swingDelayMs = Number(opts.swingDelayMs ?? 650);
    let swings = 0;
    let tossedTrash = 0;

    bot.pathfinder?.setGoal?.(null);
    bot.setControlState?.('jump', false);
    bot.setControlState?.('sprint', false);
    await equipBestWeapon(bot, { preferSword: true }).catch(() => {});

    for (let i = 0; i < maxSwings; i++) {
        if (bot.interrupt_code) break;
        bot.setControlState?.('jump', false);
        const mob = Object.values(bot.entities || {})
            .filter(e => e && e !== bot.entity && e.position && e.isValid !== false &&
                (e.type === 'hostile' || e.type === 'mob') &&
                bot.entity.position.distanceTo(e.position) <= 4.2)
            .sort((a, b) => bot.entity.position.distanceTo(a.position) - bot.entity.position.distanceTo(b.position))[0];

        if (!mob) break;
        try {
            await bot.lookAt?.(mob.position.offset(0, 0.8, 0), true);
            await bot.attack?.(mob);
            swings++;
        } catch {
            break;
        }
        await new Promise(r => setTimeout(r, swingDelayMs));
    }

    // Авто-сброс мусора фармилки
    for (const stack of (bot.inventory?.items?.() || [])) {
        if (isXpFarmTrash(stack)) {
            try {
                if (typeof bot.tossStack === 'function') {
                    await bot.tossStack(stack);
                } else {
                    await bot.toss?.(stack.type, null, stack.count);
                }
                tossedTrash += stack.count || 1;
            } catch {
                // ignore
            }
        }
    }

    return makeSkillResult({
        ok: swings > 0 || tossedTrash > 0,
        code: swings > 0 ? SKILL_CODES.OK : SKILL_CODES.NOT_FOUND,
        swings,
        tossedTrash,
        message: swings > 0
            ? `Пофармил опыт (ударов Sweeping Edge: ${swings}, сброшено мусора фермы: ${tossedTrash}).`
            : 'Рядом (<= 4.2 бл.) нет мобов на фармилке опыта.',
    });
}

/**
 * Авто-починка предмета с чарами «Починка» (Mending) на фармилке опыта:
 * - проверка mending (Data Components + NBT) и износа > 0
 * - _horizonMendingActive = true (блокирует авто-перехват off-hand тотемом/щитом)
 * - временное снятие побитой брони с mending на безопасной фармилке
 * - гарантированный возврат prevOffhandItem и брони в finally!
 */
export async function mendGearWithXpSmart(bot, targetFilter = null, opts = {}) {
    const invItems = bot.inventory?.items?.() || [];
    const wornItems = [5, 6, 7, 8, 45].map(s => bot.inventory?.slots?.[s]).filter(Boolean);
    const items = [...invItems, ...wornItems.filter(w => !invItems.includes(w))];
    const target = items.find(i =>
        targetFilter
            ? (i.name === targetFilter || matchesFamily(targetFilter, i.name))
            : (hasMendingEnchant(i) && (getItemDurabilityInfo(i)?.used ?? 0) > 0)
    ) || (targetFilter ? null : items.find(i => (getItemDurabilityInfo(i)?.used ?? 0) > 0));

    if (!target) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: targetFilter
                ? `В инвентаре не найден предмет «${ruLabel(targetFilter)}» для починки.`
                : 'В инвентаре нет повреждённых предметов для починки опытом.',
        });
    }

    if (!hasMendingEnchant(target)) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.INVALID_ARGS,
            missingMending: true,
            message: `На предмете ${ruLabel(target.name)} нет чар Починка — опытом не починить, давай на наковальне!`,
        });
    }

    const durBefore = getItemDurabilityInfo(target);
    if (!durBefore || durBefore.used <= 0) {
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            alreadyFull: true,
            message: `${ruLabel(target.name)} уже полностью целый — починка не требуется.`,
        });
    }

    const prevOffhandItem = bot.inventory?.slots?.[45] || null;
    const removedArmor = [];
    const armorSlots = [
        [5, 'head'],
        [6, 'torso'],
        [7, 'legs'],
        [8, 'feet'],
    ];
    let targetOriginalArmorDest = null;
    for (const [slotIdx, dest] of armorSlots) {
        if (bot.inventory?.slots?.[slotIdx] === target) {
            targetOriginalArmorDest = dest;
            break;
        }
    }

    bot._horizonMendingActive = true;
    let swings = 0;

    try {
        // 1. Временно снимаем побитую броню с mending на безопасной фармилке, чтобы 100% XP шло в целевой предмет
        if (opts.safeFarm !== false) {
            for (const [slotIdx, dest] of armorSlots) {
                const piece = bot.inventory?.slots?.[slotIdx];
                if (!piece || piece === target) continue;
                const pDur = getItemDurabilityInfo(piece);
                if (hasMendingEnchant(piece) && pDur && pDur.used > 0) {
                    try {
                        await bot.unequip?.(dest);
                        removedArmor.push({ item: piece, dest });
                    } catch {
                        // ignore
                    }
                }
            }
        }

        // 2. Перекладываем чинимый инструмент в off-hand, а меч оставляем в правой руке
        await bot.equip?.(target, 'off-hand');
        await equipBestWeapon(bot, { preferSword: true }).catch(() => {});

        // 3. Цикл чистки мобов без прыжков (Sweeping Edge) до починки или maxSwings
        const res = await farmXpSmart(bot, {
            maxSwings: opts.maxSwings ?? 8,
            swingDelayMs: opts.swingDelayMs ?? 650,
        });
        swings = res.swings || 0;
    } finally {
        // 4. Гарантированный возврат тотема/щита в off-hand и снятой брони обратно (ищем свежий Item, чтобы simple_inventory не сделал NO-OP по старому .slot!)
        const findFresh = (saved) => {
            if (!saved) return null;
            const cur = bot.inventory?.items?.() || [];
            return cur.find(i =>
                i.name === saved.name &&
                (saved.type == null || i.type === saved.type) &&
                (saved.durabilityUsed == null || i.durabilityUsed === saved.durabilityUsed) &&
                (saved.components?.length || 0) === (i.components?.length || 0)
            ) || cur.find(i => i.name === saved.name && (saved.type == null || i.type === saved.type)) || saved;
        };
        if (prevOffhandItem) {
            try { await bot.equip?.(findFresh(prevOffhandItem), 'off-hand'); } catch { /* ignore */ }
        }
        if (targetOriginalArmorDest) {
            try { await bot.equip?.(findFresh(target), targetOriginalArmorDest); } catch { /* ignore */ }
        }
        for (const { item, dest } of removedArmor) {
            try { await bot.equip?.(findFresh(item), dest); } catch { /* ignore */ }
        }
        bot._horizonMendingActive = false;
    }

    return makeSkillResult({
        ok: true,
        code: SKILL_CODES.OK,
        swings,
        removedArmorCount: removedArmor.length,
        restoredOffhand: Boolean(prevOffhandItem),
        message: `Починил ${ruLabel(target.name)} опытом (ударов: ${swings}, вернул ${prevOffhandItem ? ruLabel(prevOffhandItem.name) : 'левую руку'} и броню).`,
    });
}
