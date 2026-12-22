// Умный боевой движок Horizon для Mindcraft-CE:
// - правильные критические удары по таймингу падения (прыжок -> фаза падения vy < -0.05 -> удар без спринта)
// - уклонение от летящих стрел и снарядов (перпендикулярный манс по траектории)
// - мансы в дуэли и отход от толпы (3–5+ мобов) с быстрыми ударами на дистанции
// - проверка безопасности шага: защита от падения с высоты > 2 бл., в лаву, огонь и глубокие ямы

import * as mc from '../utils/mcdata.js';
import Vec3 from 'vec3';
import { withTimeout } from './skill_result.js';
import { getGlobalBrain } from './global_brain.js';
import { getBowPredictor, solveArrowBallistics, trackArrowAndCalibrate } from './bow_sniper.js';

const HAZARD_BLOCKS = new Set([
    'lava', 'flowing_lava', 'fire', 'soul_fire', 'magma_block',
    'cactus', 'sweet_berry_bush', 'powder_snow', 'wither_rose',
]);

const PROJECTILE_NAMES = new Set([
    'arrow', 'spectral_arrow', 'trident', 'fireball', 'small_fireball',
    'dragon_fireball', 'wither_skull', 'wind_charge', 'breeze_wind_charge', 'shulker_bullet',
]);

const ZERO_GRAVITY_PROJECTILES = new Set([
    'fireball', 'small_fireball', 'dragon_fireball', 'wither_skull', 'wind_charge', 'breeze_wind_charge', 'shulker_bullet',
]);

const RANGED_HOSTILE_NAMES = new Set([
    'skeleton', 'stray', 'bogged', 'pillager', 'blaze', 'ghast', 'piglin',
]);

export function isCreeperIgnited(mob) {
    if (!mob?.metadata) return false;
    // MC 1.21.6 creeper metadata: [16] swell_dir (1=igniting, -1=idle), [18] is_ignited; [17] is_powered (NOT ignited!)
    return mob.metadata[16] === 1 || mob.metadata[18] === true;
}

export function anyCreeperIgnitedNear(bot, maxRange = 4.2) {
    if (!bot?.entity?.position || !bot?.entities) return null;
    const pos = bot.entity.position;
    let closest = null;
    let minDist = Infinity;
    for (const e of Object.values(bot.entities)) {
        if (!e || e.id === bot.entity.id || e.isValid === false || !e.position) continue;
        if (e.name !== 'creeper' || !isCreeperIgnited(e)) continue;
        const d = pos.distanceTo(e.position);
        if (d <= maxRange && d < minDist) {
            minDist = d;
            closest = e;
        }
    }
    return closest;
}

/**
 * Пошаговая баллистическая трассировка снаряда (с гравитацией стрел и проверкой преград).
 */
export function simulateProjectileToTarget(bot, ent, targetPos, maxTicks = 30) {
    if (!ent?.position || !ent?.velocity || !targetPos) return null;
    const name = String(ent.name || '').toLowerCase();
    const isProj = ent.type === 'projectile' || PROJECTILE_NAMES.has(name);
    if (!isProj) return null;

    let vx = Number(ent.velocity.x || 0);
    let vy = Number(ent.velocity.y || 0);
    let vz = Number(ent.velocity.z || 0);
    const speedTotal = Math.hypot(vx, vy, vz);
    const speedHoriz = Math.hypot(vx, vz);
    if (speedTotal < 0.08 || speedHoriz < 0.03) return null;

    const zeroG = ZERO_GRAVITY_PROJECTILES.has(name);
    const drag = zeroG ? 1.0 : 0.99;
    const gravity = zeroG ? 0.0 : 0.05;

    let px = Number(ent.position.x);
    let py = Number(ent.position.y);
    let pz = Number(ent.position.z);

    for (let tick = 1; tick <= maxTicks; tick++) {
        const subSteps = typeof bot?.blockAt === 'function'
            ? Math.max(1, Math.min(8, Math.ceil(Math.hypot(vx, vy, vz) * 2)))
            : 1;
        const stepX = vx / subSteps;
        const stepY = vy / subSteps;
        const stepZ = vz / subSteps;
        for (let s = 0; s < subSteps; s++) {
            px += stepX;
            py += stepY;
            pz += stepZ;
            if (typeof bot?.blockAt === 'function') {
                const blk = bot.blockAt(new Vec3(Math.floor(px), Math.floor(py), Math.floor(pz)));
                if (blk && !isAirLike(blk) && blk.boundingBox === 'block') {
                    return null; // снаряд воткнётся в твёрдый блок раньше цели
                }
            }
            const horizDist = Math.hypot(px - targetPos.x, pz - targetPos.z);
            if (horizDist <= 1.15 && py >= targetPos.y - 0.25 && py <= targetPos.y + 2.1) {
                return { ttiTicks: tick, hitPos: { x: px, y: py, z: pz } };
            }
        }

        vx *= drag;
        vy = vy * drag - gravity;
        vz *= drag;
    }
    return null;
}

function isTransparentSightBlock(blk) {
    if (!blk?.name) return true;
    if (blk.boundingBox && blk.boundingBox !== 'block') return true;
    const n = blk.name;
    return n === 'air' || n === 'cave_air' || n === 'void_air' ||
        n === 'water' || n === 'flowing_water' ||
        n.endsWith('_leaves') ||
        n.includes('fence') || n.includes('gate') || n.endsWith('_bars');
}

function hasClearSightBetween(bot, fromPos, toPos) {
    if (typeof bot?.blockAt !== 'function' || !fromPos || !toPos) return true;
    const fx = fromPos.x;
    const fy = fromPos.y + 1.5;
    const fz = fromPos.z;
    const tx = toPos.x;
    const ty = toPos.y + 1.0;
    const tz = toPos.z;
    const base = bot.entity?.position;
    if (!base?.offset) return true;

    const dist = Math.hypot(tx - fx, ty - fy, tz - fz);
    const steps = Math.max(4, Math.min(200, Math.ceil(dist / 0.5)));
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        const px = fx + (tx - fx) * t;
        const py = fy + (ty - fy) * t;
        const pz = fz + (tz - fz) * t;
        const blk = bot.blockAt(base.offset(px - base.x, py - base.y, pz - base.z));
        if (blk && !isTransparentSightBlock(blk)) {
            return false;
        }
    }
    return true;
}

function pickSafeInterceptPoint(bot, ownerPos, dirX, dirZ) {
    const len = Math.hypot(dirX, dirZ);
    const ux = len > 1e-6 ? dirX / len : 1;
    const uz = len > 1e-6 ? dirZ / len : 0;
    const base = bot.entity?.position;
    const mkPoint = (d) => ({
        x: ownerPos.x + ux * d,
        y: ownerPos.y,
        z: ownerPos.z + uz * d,
    });
    if (typeof bot?.blockAt !== 'function' || !base?.offset) {
        return mkPoint(1.35);
    }
    for (const dist of [1.35, 1.1, 1.7, 2.0]) {
        const pt = mkPoint(dist);
        const dxB = pt.x - base.x;
        const dyB = pt.y - base.y;
        const dzB = pt.z - base.z;
        const feet = bot.blockAt(base.offset(dxB, dyB, dzB));
        const head = bot.blockAt(base.offset(dxB, dyB + 1.0, dzB));
        const below1 = bot.blockAt(base.offset(dxB, dyB - 1, dzB));
        const below2 = bot.blockAt(base.offset(dxB, dyB - 2, dzB));
        if (HAZARD_BLOCKS.has(feet?.name) || HAZARD_BLOCKS.has(head?.name) || HAZARD_BLOCKS.has(below1?.name)) {
            continue;
        }
        if (isSolidFloor(feet) && isSolidFloor(head)) continue;
        if (!isSolidFloor(below1) && !isSolidFloor(below2)) continue;
        return pt;
    }
    return mkPoint(1.35);
}

function isAirLike(blk) {
    if (!blk?.name) return true;
    return blk.name === 'air' || blk.name === 'cave_air' || blk.name === 'void_air';
}

function isSolidFloor(blk) {
    if (!blk?.name) return false;
    if (isAirLike(blk) || HAZARD_BLOCKS.has(blk.name)) return false;
    if (blk.name === 'water' || blk.name === 'flowing_water') return false;
    return blk.boundingBox ? blk.boundingBox === 'block' : true;
}

/**
 * Проверяет, безопасно ли делать боевой манс в направлении (dx, dz):
 * запрещает шаг в лаву/огонь/кактус, глухую стену и на обрыв/яму глубиной > 2 блоков.
 */
export function isSafeCombatStep(bot, dx, dz) {
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return true;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) return false;
    const ux = dx / len;
    const uz = dz / len;
    const pos = bot.entity.position;

    for (const dist of [0.6, 1.15, 1.85]) {
        const cx = Math.floor(pos.x + ux * dist);
        const cz = Math.floor(pos.z + uz * dist);
        const cy = Math.floor(pos.y);

        const feetBlk = bot.blockAt(pos.offset(ux * dist, 0, uz * dist));
        const headBlk = bot.blockAt(pos.offset(ux * dist, 1.2, uz * dist));
        const aboveBlk = bot.blockAt(pos.offset(ux * dist, 2.0, uz * dist));

        if (HAZARD_BLOCKS.has(feetBlk?.name) || HAZARD_BLOCKS.has(headBlk?.name)) {
            return false;
        }
        // Стена в 2 блока: пройти нельзя (1 блок на уровне ног можно перепрыгнуть, если над ним свободно)
        if (!isAirLike(feetBlk) && isSolidFloor(feetBlk) && !isAirLike(headBlk) && isSolidFloor(headBlk)) {
            return false;
        }
        if (!isAirLike(feetBlk) && isSolidFloor(feetBlk) && !isAirLike(aboveBlk) && isSolidFloor(aboveBlk)) {
            return false;
        }

        // Проверяем глубину пола: в пределах <= 2 блоков вниз должен быть твёрдый пол без лавы/глубокой воды
        let foundSafeFloor = false;
        for (let drop = 1; drop <= 3; drop++) {
            const checkPos = { x: cx, y: cy - drop, z: cz, offset: pos.offset.bind(pos) };
            const blk = bot.blockAt(pos.offset(ux * dist, -drop, uz * dist));
            if (blk && HAZARD_BLOCKS.has(blk.name)) {
                return false;
            }
            if (blk?.name === 'water' || blk?.name === 'flowing_water') {
                // Мелкая вода допустима, только если прямо под ней есть дно
                const underWater = bot.blockAt(pos.offset(ux * dist, -drop - 1, uz * dist));
                if (drop <= 2 && isSolidFloor(underWater)) {
                    foundSafeFloor = true;
                    break;
                }
                return false;
            }
            if (isSolidFloor(blk)) {
                if (drop <= 2 || !isAirLike(feetBlk)) {
                    foundSafeFloor = true;
                }
                break;
            }
            void checkPos;
        }
        if (!foundSafeFloor) {
            return false;
        }
    }
    return true;
}

/**
 * Подбирает безопасный единичный вектор манса ближе всего к (desiredDx, desiredDz),
 * перебирая отклонения [0°, ±35°, ±70°, ±110°, 180°]. Возвращает null, если со всех сторон обрыв/лава.
 */
export function chooseSafeCombatDir(bot, desiredDx, desiredDz) {
    const len = Math.hypot(desiredDx, desiredDz);
    const baseAngle = len > 1e-6 ? Math.atan2(desiredDz, desiredDx) : 0;
    const anglesDeg = [0, 35, -35, 70, -70, 110, -110, 180];

    for (const deg of anglesDeg) {
        const rad = baseAngle + (deg * Math.PI) / 180;
        const dx = Math.cos(rad);
        const dz = Math.sin(rad);
        if (isSafeCombatStep(bot, dx, dz)) {
            return {
                dx,
                dz,
                yaw: Math.atan2(-dx, -dz),
            };
        }
    }
    return null;
}

/**
 * Ищет ВСЕ летящие в бота стрелы/снаряды и выбирает безопасный вектор уклонения,
 * максимизирующий минимальный зазор до траекторий всех угроз (от 1 скелета и от толпы вокруг).
 */
export function detectIncomingProjectileThreat(bot, maxRange = 22) {
    if (!bot?.entity?.position || !bot?.entities) return null;
    const botPos = bot.entity.position;
    const entities = Object.values(bot.entities);

    const threats = [];
    for (const ent of entities) {
        if (!ent || ent.id === bot.entity.id || !ent.position || !ent.velocity) continue;
        const dist = botPos.distanceTo(ent.position);
        if (dist > maxRange || dist < 0.3) continue;

        const sim = simulateProjectileToTarget(bot, ent, botPos, 35);
        if (!sim) continue;

        const vx = Number(ent.velocity.x || 0);
        const vz = Number(ent.velocity.z || 0);
        const speedHoriz = Math.hypot(vx, vz);
        if (speedHoriz < 0.03) continue;

        const rx = botPos.x - ent.position.x;
        const rz = botPos.z - ent.position.z;
        const ux = vx / speedHoriz;
        const uz = vz / speedHoriz;
        const perpDist = Math.abs(rx * uz - rz * ux);

        threats.push({
            entity: ent,
            ttiTicks: sim.ttiTicks,
            hitPos: sim.hitPos,
            perpDist,
            ux,
            uz,
            rx,
            rz,
        });
    }

    if (threats.length === 0) return null;
    threats.sort((a, b) => a.ttiTicks - b.ttiTicks);
    const primary = threats[0];

    // Формируем 8 кандидатов направлений: сначала оба перпендикуляра к ближайшей стреле, затем 6 углов по кругу
    const cross = primary.rx * primary.uz - primary.rz * primary.ux;
    const prefSign = cross >= 0 ? 1 : -1;
    const baseAngle = Math.atan2(primary.ux * prefSign, -primary.uz * prefSign);
    const candidateDirs = [
        [-primary.uz * prefSign, primary.ux * prefSign],
        [primary.uz * prefSign, -primary.ux * prefSign],
    ];
    for (let k = 1; k < 8; k++) {
        const ang = baseAngle + (k * Math.PI) / 4;
        candidateDirs.push([Math.cos(ang), Math.sin(ang)]);
    }

    // Оцениваем каждое безопасное направление по минимальному зазору до ВСЕХ летящих стрел
    const stepTestDist = 1.65;
    let bestDir = null;
    let bestScore = -Infinity;

    for (let i = 0; i < candidateDirs.length; i++) {
        const [dx, dz] = candidateDirs[i];
        const safeDir = chooseSafeCombatDir(bot, dx, dz);
        if (!safeDir) continue;
        const testX = botPos.x + safeDir.dx * stepTestDist;
        const testZ = botPos.z + safeDir.dz * stepTestDist;

        let minClearance = Infinity;
        for (const t of threats) {
            const tx = testX - t.entity.position.x;
            const tz = testZ - t.entity.position.z;
            const clearance = Math.abs(tx * t.uz - tz * t.ux);
            // Учитываем, насколько близко по времени прилетит эта стрела
            const weighted = clearance - (t.ttiTicks <= 8 ? 0.25 : 0);
            if (weighted < minClearance) minClearance = weighted;
        }
        // Небольшой бонус за чистый перпендикуляр к ближайшей стреле
        const orthoBonus = i < 2 ? 0.15 : 0;
        const totalScore = minClearance + orthoBonus;
        if (totalScore > bestScore) {
            bestScore = totalScore;
            bestDir = safeDir;
        }
    }

    // Если стрела уже в упор (<= 5 тиков) или некуда уйти с безопасным зазором — разворот лицом + щит!
    const preferShield = Boolean(!bestDir || primary.ttiTicks <= 5 || (threats.length >= 2 && bestScore < 0.85));

    return {
        entity: primary.entity,
        ttiTicks: primary.ttiTicks,
        perpDist: primary.perpDist,
        dodgeDir: bestDir,
        threatCount: threats.length,
        preferShield,
    };
}

/**
 * Оценивает толпу врагов рядом (3+ моба в радиусе 7.5м) и вычисляет безопасный вектор отхода/кайта.
 */
export function computeCrowdKiteVector(bot, hostiles = null) {
    if (!bot?.entity?.position) return { crowdMode: false, count: 0, dir: null };
    const botPos = bot.entity.position;
    const list = hostiles || Object.values(bot.entities || {}).filter(e =>
        e && e.id !== bot.entity.id && e.position && mc.isHostile(e)
    );

    const close = list.filter(e => botPos.distanceTo(e.position) <= 7.5);
    const crowdMode = close.length >= 3;
    if (close.length === 0) {
        return { crowdMode: false, count: 0, dir: null };
    }

    let pushX = 0;
    let pushZ = 0;
    for (const mob of close) {
        const dx = botPos.x - mob.position.x;
        const dz = botPos.z - mob.position.z;
        const d2 = Math.max(0.8, dx * dx + dz * dz);
        pushX += dx / d2;
        pushZ += dz / d2;
    }

    const dir = chooseSafeCombatDir(bot, pushX, pushZ);
    return {
        crowdMode,
        count: close.length,
        dir,
    };
}

/**
 * Правильный критический удар в Minecraft:
 * снимает спринт -> прыгает ПЕРВЫМ -> ждёт фазы падения (velocity.y < -0.05) -> наносит удар!
 */
/**
 * Возвращает ванильный кулдаун атаки (мс) для предмета в основной руке.
 */
export function getWeaponCooldownMs(bot) {
    const name = String(bot?.heldItem?.name || '').toLowerCase();
    if (!name) return 300;
    if (name === 'mace') return 1670;
    if (name === 'trident') return 910;
    if (name === 'wooden_axe' || name === 'stone_axe') return 1250;
    if (name === 'iron_axe') return 1115;
    if (name.endsWith('_axe')) return 1000;
    if (name.endsWith('_shovel')) return 1000;
    if (name.endsWith('_pickaxe')) return 835;
    if (name.endsWith('_sword')) return 625;
    return 300;
}

/**
 * Честный ванильный критический удар:
 * снимает спринт -> прыгает -> наводится на взлёте -> ждёт реального падения (fallDistance > 0, vy <= -0.10)
 * и готовности кулдауна оружия -> бьёт строго в падении!
 */
export async function performCriticalHit(bot, mob, setCtrl, opts = {}) {
    if (!bot?.entity?.position || !mob?.position) return opts.returnDetail ? { ok: false, aborted: false } : false;
    const ctrl = setCtrl || ((b, k, v) => b.setControlState?.(k, v));
    const cooldownMs = getWeaponCooldownMs(bot);
    const lastAttackAt = opts.lastAttackAt ?? bot._lastAttackAt ?? 0;

    const checkEmergencyAbort = () => {
        if (opts.shouldAbort?.()) return 'caller_abort';
        const ignited = anyCreeperIgnitedNear(bot, 4.2);
        if (ignited) return 'ignited_creeper';
        if (!opts.shieldRaised) {
            const proj = detectIncomingProjectileThreat(bot, 12);
            if (proj && proj.ttiTicks <= 8) return 'incoming_projectile';
        }
        return null;
    };

    const waitTickStep = () => {
        if (typeof bot.once !== 'function') {
            return new Promise(resolve => {
                const t = setTimeout(resolve, 25);
                t?.unref?.();
            });
        }
        let onTick = null;
        return withTimeout(
            new Promise(resolve => {
                onTick = resolve;
                bot.once('physicsTick', onTick);
            }),
            25,
            () => null
        ).finally(() => {
            if (onTick) {
                bot.off?.('physicsTick', onTick);
                bot.removeListener?.('physicsTick', onTick);
            }
        });
    };

    const wasSprinting = Boolean(bot.controlState?.sprint || bot.entity.isSprinting);
    ctrl(bot, 'sprint', false);
    ctrl(bot, 'forward', false);
    if (wasSprinting) {
        await new Promise(r => setTimeout(r, 55));
    }

    const aimHeight = mob.name === 'enderman' ? 0.55 : (mob.height || 1.8) * 0.72;
    try {
        await bot.lookAt?.(mob.position.offset(0, aimHeight, 0), true);
    } catch {
        // ignore look errors on mocks
    }

    try {
        const inLiquid = Boolean(bot.entity.isInWater || bot.entity.isInLava);
        const ceiling = bot.blockAt?.(bot.entity.position.offset(0, 2.05, 0));
        const lowCeiling = Boolean(ceiling && !isAirLike(ceiling) && ceiling.boundingBox === 'block');
        let critWindowReady = false;

        if (bot.entity.onGround && !inLiquid && !lowCeiling) {
            const waitCd = cooldownMs - 380 - (Date.now() - lastAttackAt);
            if (waitCd > 0 && waitCd <= 900) {
                await new Promise(r => setTimeout(r, waitCd));
            }
            ctrl(bot, 'jump', true);
            const started = Date.now();
            let leftGround = false;
            let peakY = bot.entity.position.y;
            let fallTicks = 0;
            let aimedInAir = false;

            while (!bot.interrupt_code && bot.entities?.[mob.id] && Date.now() - started < 780) {
                await waitTickStep();
                const abortReason = checkEmergencyAbort();
                if (abortReason) {
                    bot?._horizonDecisionLogger?.log?.('COMBAT_FRAME', { aborted: true, reason: abortReason, mob: mob.name });
                    return opts.returnDetail ? { ok: false, aborted: true, reason: abortReason } : false;
                }
                const elapsed = Date.now() - started;
                const curY = bot.entity.position.y;
                const onGroundNow = Boolean(bot.entity.onGround);

                if (!leftGround) {
                    if (!onGroundNow) {
                        leftGround = true;
                        ctrl(bot, 'jump', false);
                        if (curY > peakY) peakY = curY;
                    } else if (elapsed >= 240) {
                        ctrl(bot, 'jump', false);
                        break; // не смог подпрыгнуть (потолок или блок)
                    }
                    continue;
                }

                if (curY > peakY) peakY = curY;
                if (onGroundNow) break;

                // Наводимся на взлёте, а не перед самым ударом, чтобы не мешать пакету падения
                if (!aimedInAir) {
                    aimedInAir = true;
                    bot.lookAt?.(mob.position.offset(0, aimHeight, 0), true).catch?.(() => {});
                }

                const dAir = bot.entity.position.distanceTo(mob.position);
                if (dAir > 3.1 && dAir <= 4.2) {
                    ctrl(bot, 'sprint', false);
                    ctrl(bot, 'forward', true);
                } else {
                    ctrl(bot, 'forward', false);
                }

                const vy = bot.entity.velocity?.y;
                const falling = vy != null
                    ? (vy <= -0.11 && (curY <= peakY - 0.11 || ++fallTicks >= 3))
                    : (curY <= peakY - 0.11 || elapsed >= 340);

                if (falling) {
                    const sinceLastHit = Date.now() - lastAttackAt;
                    const scaleReady = bot.attackStrengthScale == null || bot.attackStrengthScale > 0.92;
                    if (sinceLastHit >= cooldownMs * 0.92 && scaleReady) {
                        critWindowReady = true;
                        break;
                    }
                }
            }
        } else if (!bot.entity.onGround && !inLiquid) {
            const airWaitStart = Date.now();
            let peakY = bot.entity.position.y;
            let fallTicks = 0;
            while (!bot.interrupt_code && bot.entities?.[mob.id] && !bot.entity.onGround && Date.now() - airWaitStart < 450) {
                const abortReason = checkEmergencyAbort();
                if (abortReason) {
                    bot?._horizonDecisionLogger?.log?.('COMBAT_FRAME', { aborted: true, reason: abortReason, mob: mob.name });
                    return opts.returnDetail ? { ok: false, aborted: true, reason: abortReason } : false;
                }
                const curY = bot.entity.position.y;
                if (curY > peakY) peakY = curY;
                const vy = bot.entity.velocity?.y;
                const falling = vy == null || (vy <= -0.11 && (curY <= peakY - 0.11 || ++fallTicks >= 3));
                const scaleReady = bot.attackStrengthScale == null || bot.attackStrengthScale > 0.92;
                if (falling && scaleReady && Date.now() - lastAttackAt >= cooldownMs * 0.92) {
                    critWindowReady = true;
                    break;
                }
                await waitTickStep();
            }
        } else if (lowCeiling) {
            const waitLeft = Math.max(0, cooldownMs * 0.93 - (Date.now() - lastAttackAt));
            if (waitLeft > 0 && waitLeft <= 450) {
                await new Promise(r => setTimeout(r, waitLeft));
            }
            if (Date.now() - lastAttackAt >= cooldownMs * 0.93) {
                critWindowReady = true;
            }
        }

        if (bot.interrupt_code || !bot.entities?.[mob.id]) {
            return opts.returnDetail ? { ok: false, aborted: false } : false;
        }
        const abortBeforeStrike = checkEmergencyAbort();
        if (abortBeforeStrike) {
            return opts.returnDetail ? { ok: false, aborted: true, reason: abortBeforeStrike } : false;
        }
        const dist = bot.entity.position.distanceTo(mob.position);
        const maxReach = 3.35 + ((Number(mob.width) || 0.6) * 0.5);
        const scaleOk = bot.attackStrengthScale == null || bot.attackStrengthScale > 0.92;
        const canFallbackHit = critWindowReady || (dist <= maxReach && scaleOk && Date.now() - lastAttackAt >= cooldownMs * 0.92);
        if (!canFallbackHit || dist > maxReach) {
            return opts.returnDetail ? { ok: false, aborted: false } : false;
        }

        ctrl(bot, 'sprint', false);
        bot.attack(mob);
        bot._lastAttackAt = Date.now();
        return opts.returnDetail ? { ok: true, aborted: false } : true;
    } catch {
        return opts.returnDetail ? { ok: false, aborted: false } : false;
    } finally {
        ctrl(bot, 'jump', false);
        ctrl(bot, 'forward', false);
        ctrl(bot, 'sprint', false);
    }
}

/**
 * Определяет, является ли моб стрелком и натягивает ли он сейчас лук/арбалет по metadata[8] / metadata[15].
 */
export function isRangedMobAiming(entity) {
    if (!entity?.position) return { isRanged: false, usingItem: false, aggressive: false };
    const name = String(entity.name || '').toLowerCase();
    if (!RANGED_HOSTILE_NAMES.has(name)) {
        return { isRanged: false, usingItem: false, aggressive: false };
    }
    const livingFlags = Number(entity.metadata?.[8] ?? 0);
    const mobFlags = Number(entity.metadata?.[15] ?? 0);
    let usingItem = (livingFlags & 1) !== 0;
    let aggressive = (mobFlags & 4) !== 0;
    if (name === 'ghast' && entity.metadata?.[16] === true) {
        usingItem = true;
        aggressive = true;
    } else if (name === 'blaze' && (Number(entity.metadata?.[16] ?? 0) & 1) !== 0) {
        usingItem = true;
        aggressive = true;
    } else if (name === 'pillager' && entity.metadata?.[17] === true) {
        usingItem = true;
        aggressive = true;
    }
    if (name === 'piglin') {
        const held = entity.heldItem?.name || entity.equipment?.[0]?.name || '';
        if (held && held !== 'crossbow' && !usingItem) {
            return { isRanged: false, usingItem: false, aggressive };
        }
    }
    return { isRanged: true, usingItem, aggressive };
}

/**
 * Возвращает единичный вектор взгляда/прицела моба по headYaw (или yaw) и pitch.
 */
export function getMobAimRay(entity) {
    if (!entity) return null;
    const yaw = typeof entity.headYaw === 'number'
        ? entity.headYaw
        : (typeof entity.yaw === 'number' ? entity.yaw : null);
    if (yaw == null) return null;
    const pitch = typeof entity.pitch === 'number' ? entity.pitch : 0;
    const cosP = Math.cos(pitch);
    return {
        x: -Math.sin(yaw) * cosP,
        y: Math.sin(pitch),
        z: -Math.cos(yaw) * cosP,
    };
}

/**
 * Оценивает текущее HP охраняемого игрока по metadata[9] / health и недавним ударам.
 */
export function getPlayerHealthInfo(bot, ownerEntity, lowHpThreshold = 10) {
    const metaHp = ownerEntity?.metadata?.[9];
    const rawHp = (typeof metaHp === 'number' && Number.isFinite(metaHp) && metaHp >= 0 && metaHp <= 40)
        ? metaHp
        : (typeof ownerEntity?.health === 'number' && Number.isFinite(ownerEntity.health) ? ownerEntity.health : null);
    const hurtAt = ownerEntity?.id != null ? (bot?._playerHurtAt?.get?.(ownerEntity.id) || 0) : 0;
    const recentlyHurt = Date.now() - hurtAt <= 6000;
    return {
        hp: rawHp,
        isLowHp: rawHp != null ? rawHp <= lowHpThreshold : recentlyHurt,
        recentlyHurt,
    };
}

/**
 * Анализирует трейсеры летящих стрел и направления прицела скелетов/стрелков в сторону охраняемого игрока,
 * возвращая приоритетную угрозу и точку перехвата между стрелком и игроком.
 */
export function analyzeRangedThreatsForTarget(bot, ownerEntity, maxRange = 22) {
    if (!bot?.entity?.position || !ownerEntity?.position || !bot?.entities) return null;
    const ownerPos = ownerEntity.position;
    const threats = [];

    for (const ent of Object.values(bot.entities)) {
        if (!ent || ent.id === bot.entity.id || ent.id === ownerEntity.id || !ent.position) continue;
        const name = String(ent.name || '').toLowerCase();

        // 1. Трейсер летящего снаряда в игрока (с баллистикой и преградами)
        if ((ent.type === 'projectile' || PROJECTILE_NAMES.has(name)) && ent.velocity) {
            const dist = ownerPos.distanceTo(ent.position);
            if (dist > maxRange || dist < 0.3) continue;
            const sim = simulateProjectileToTarget(bot, ent, ownerPos, 28);
            if (!sim) continue;

            const vx = Number(ent.velocity.x || 0);
            const vz = Number(ent.velocity.z || 0);
            const speedHoriz = Math.hypot(vx, vz);
            if (speedHoriz < 0.05) continue;

            const ux = vx / speedHoriz;
            const uz = vz / speedHoriz;
            const dirToShooterX = -ux;
            const dirToShooterZ = -uz;
            threats.push({
                kind: 'projectile',
                entity: ent,
                shooter: null,
                ttiTicks: sim.ttiTicks,
                dist,
                dirX: dirToShooterX,
                dirZ: dirToShooterZ,
                facePos: ent.position,
                interceptPos: pickSafeInterceptPoint(bot, ownerPos, dirToShooterX, dirToShooterZ),
                urgency: 1000 - sim.ttiTicks * 25,
            });
            continue;
        }

        // 2. Стреляющий моб, который целится в игрока
        if (ent.isValid === false) continue;
        const entHp = ent.metadata?.[9] ?? ent.health;
        if (typeof entHp === 'number' && entHp <= 0) continue;

        const aimState = isRangedMobAiming(ent);
        if (!aimState.isRanged) continue;

        const dx = ownerPos.x - ent.position.x;
        const dy = (ownerPos.y + 1.0) - (ent.position.y + 1.5);
        const dz = ownerPos.z - ent.position.z;
        const distHoriz = Math.hypot(dx, dz);
        const dist = Math.hypot(distHoriz, dy);
        if (dist > maxRange || dist < 1.0) continue;
        if (!hasClearSightBetween(bot, ent.position, ownerPos)) continue;

        const invDist = 1 / dist;
        const toOwnerX = dx * invDist;
        const toOwnerY = dy * invDist;
        const toOwnerZ = dz * invDist;

        const ray = getMobAimRay(ent);
        const cosAngle = ray ? (ray.x * toOwnerX + ray.y * toOwnerY + ray.z * toOwnerZ) : 0;
        const clampedCos = Math.max(-1, Math.min(1, cosAngle));
        const lateralError = dist * Math.sqrt(Math.max(0, 1 - clampedCos * clampedCos));

        const isAimingAtOwner =
            (aimState.usingItem && (ray ? (cosAngle >= 0.80 && lateralError <= 2.8) : dist <= 18)) ||
            (aimState.aggressive && ray && cosAngle >= 0.90 && lateralError <= 2.1 && dist <= 18);
        if (!isAimingAtOwner) continue;

        const dirToShooterX = -dx / Math.max(0.01, distHoriz);
        const dirToShooterZ = -dz / Math.max(0.01, distHoriz);
        const urgency =
            (aimState.usingItem ? 600 : (aimState.aggressive ? 360 : 220)) +
            Math.max(0, 1 - lateralError / 3) * 120 +
            Math.max(0, 22 - dist) * 8;

        threats.push({
            kind: 'shooter',
            entity: ent,
            shooter: ent,
            aimState,
            cosAngle,
            lateralError,
            dist,
            dirX: dirToShooterX,
            dirZ: dirToShooterZ,
            facePos: ent.position,
            interceptPos: pickSafeInterceptPoint(bot, ownerPos, dirToShooterX, dirToShooterZ),
            urgency,
        });
    }

    if (threats.length === 0) return null;
    threats.sort((a, b) => b.urgency - a.urgency);

    const primary = threats[0];
    let interceptPos = primary.interceptPos;
    const shooterThreats = threats.filter(t => t.kind === 'shooter');

    // Если два стрелка стоят в одном узком секторе (<35°), встаём на биссектрису и прикрываем обоих!
    if (threats.length >= 2) {
        const a = threats[0];
        const b = threats[1];
        const dotAngle = a.dirX * b.dirX + a.dirZ * b.dirZ;
        if (dotAngle >= Math.cos((35 * Math.PI) / 180)) {
            interceptPos = pickSafeInterceptPoint(bot, ownerPos, a.dirX + b.dirX, a.dirZ + b.dirZ);
        }
    }

    return {
        threats,
        primary,
        interceptPos,
        shooterCount: shooterThreats.length,
        multiThreat: threats.length >= 2,
    };
}

/**
 * Единый Threat Scoring для ранжирования врагов вокруг бота и охраняемых игроков.
 */
export function scoreHostileThreat(bot, mob, owners = [], opts = {}) {
    if (!bot?.entity?.position || !mob?.position) return -Infinity;
    const now = opts.now ?? Date.now();
    const guardRadius = opts.guardRadius ?? 12;
    const distToBot = bot.entity.position.distanceTo(mob.position);
    let score = 100 / (distToBot + 1);

    const name = String(mob.name || '').toLowerCase();
    if (name === 'creeper') {
        if (isCreeperIgnited(mob)) score += 500;
        if (distToBot < 4.5) score += 220;
    }
    if (name === 'phantom') {
        const diving = Number(mob.velocity?.y ?? 0) < -0.10;
        if ((diving && distToBot <= 8.5) || distToBot <= 4.8) {
            score += 200; // пикирующий в упор фантом — срочный перехват!
        } else if (distToBot > 6.5) {
            score -= 180; // парящий высоко фантом — не отвлекаться от наземных врагов!
        }
    }
    const aim = isRangedMobAiming(mob);
    if (aim.usingItem) {
        score += 180;
    } else if (aim.isRanged && aim.aggressive) {
        score += 90;
    }
    const BABY_META_MOBS = new Set(['zombie', 'husk', 'drowned', 'zombie_villager', 'zombified_piglin']);
    if (mob.isBaby || (BABY_META_MOBS.has(name) && mob.metadata?.[16] === true) || (name === 'piglin' && mob.metadata?.[17] === true)) {
        score += 240;
    }
    if (name === 'evoker') {
        score += 320;
    } else if (name === 'vex') {
        score += 280;
    } else if (name === 'witch') {
        score += 240;
    } else if (name === 'ravager') {
        score += 210;
    } else if (name === 'pillager') {
        score += 170;
    } else if (name === 'blaze' || name === 'vindicator' || name === 'piglin_brute') {
        score += 150;
    } else if (!['creeper', 'skeleton', 'stray', 'bogged'].includes(name)) {
        score += 60;
    }

    if (now - (bot._lastHurtAt || 0) <= 4000 && bot._lastAttackerId === mob.id && distToBot <= 7.0) {
        score += 160;
    }

    for (const o of owners || []) {
        if (!o?.position) continue;
        const dOwner = mob.position.distanceTo(o.position);
        if (dOwner <= guardRadius) {
            const hpInfo = getPlayerHealthInfo(bot, o);
            const hp = Math.max(1, Math.min(20, hpInfo.hp ?? 20));
            const ownerRisk = Math.pow(21 - hp, 2) * 1.5;
            score += ownerRisk + Math.max(0, guardRadius - dOwner) * 3;
        }
    }

    return score;
}

/**
 * Вычисляет направление боевого стрейфа против скелета/стрелка с периодической сменой стороны.
 */
export function computeRangedStrafeDir(bot, shooter, strafeState = {}, now = Date.now()) {
    if (!bot?.entity?.position || !shooter?.position) return null;
    if (!strafeState.sign) strafeState.sign = 1;
    if (!strafeState.lastFlipAt) strafeState.lastFlipAt = now;
    if (now - strafeState.lastFlipAt >= 750) {
        strafeState.sign *= -1;
        strafeState.lastFlipAt = now;
    }

    const dx = shooter.position.x - bot.entity.position.x;
    const dz = shooter.position.z - bot.entity.position.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) return null;

    const tx = dx / len;
    const tz = dz / len;
    const aiming = isRangedMobAiming(shooter).usingItem;
    const perpWeight = aiming ? 0.85 : 0.45;
    const towardWeight = aiming ? 0.15 : 0.55;

    for (const sign of [strafeState.sign, -strafeState.sign]) {
        const px = -tz * sign;
        const pz = tx * sign;
        const dir = chooseSafeCombatDir(
            bot,
            px * perpWeight + tx * towardWeight,
            pz * perpWeight + tz * towardWeight
        );
        if (dir) {
            strafeState.sign = sign;
            return dir;
        }
    }
    return null;
}

/**
 * Отслеживает тики натяжения лука каждого стрелка (для Bait & Juke на 15–17 тике).
 */
export function updateArcherDrawTracker(bot, shooter, now = Date.now()) {
    if (!bot || !shooter?.id) return { usingItem: false, drawTicks: 0 };
    if (!bot._archerDrawMap) bot._archerDrawMap = new Map();
    const aim = isRangedMobAiming(shooter);
    if (!aim.isRanged || !aim.usingItem) {
        bot._archerDrawMap.delete(shooter.id);
        return { usingItem: false, drawTicks: 0 };
    }
    let startAt = bot._archerDrawMap.get(shooter.id);
    if (!startAt) {
        startAt = now;
        bot._archerDrawMap.set(shooter.id, startAt);
    }
    const drawTicks = Math.max(0, Math.floor((now - startAt) / 50));
    return { usingItem: true, drawTicks };
}

/**
 * Bait & Juke тактика против скелета: на 15–17 тике натяжения лука резко меняет знак стрейфа
 * или заказывает короткий щит на 350 мс под залп; при 2+ скелетах ищет живой щит (окклюзию).
 */
export function computeArcherTactic(bot, shooter, strafeState = {}, now = Date.now()) {
    if (!bot?.entity?.position || !shooter?.position) {
        return { dir: null, jukeTriggered: false, shieldBurstMs: 0, drawTicks: 0 };
    }
    if (!strafeState.sign) strafeState.sign = 1;
    const drawInfo = updateArcherDrawTracker(bot, shooter, now);
    let jukeTriggered = false;
    let shieldBurstMs = 0;

    if (drawInfo.usingItem && drawInfo.drawTicks >= 15 && drawInfo.drawTicks <= 18) {
        if (strafeState.lastJukeShotAt !== bot._archerDrawMap?.get(shooter.id)) {
            strafeState.sign *= -1;
            strafeState.lastFlipAt = now;
            strafeState.lastJukeShotAt = bot._archerDrawMap?.get(shooter.id);
            jukeTriggered = true;
            shieldBurstMs = 350;
        }
    }

    // При 2+ стрелках — пытаемся заслонить второго первым (line-of-occlusion)
    const archers = [];
    if (bot.entities) {
        for (const id in bot.entities) {
            const e = bot.entities[id];
            if (!e || e.id === bot.entity.id || !e.position || e.isValid === false) continue;
            if (RANGED_HOSTILE_NAMES.has(String(e.name || '').toLowerCase()) && bot.entity.position.distanceTo(e.position) <= 22) {
                archers.push(e);
            }
        }
    }
    if (archers.length >= 2) {
        const second = archers.find(a => a.id !== shooter.id);
        if (second) {
            const sx = shooter.position.x - second.position.x;
            const sz = shooter.position.z - second.position.z;
            const sLen = Math.hypot(sx, sz);
            if (sLen > 0.5) {
                // Целевая позиция — на продолжении линии second -> shooter
                const idealX = shooter.position.x + (sx / sLen) * 2.8;
                const idealZ = shooter.position.z + (sz / sLen) * 2.8;
                const occDir = chooseSafeCombatDir(bot, idealX - bot.entity.position.x, idealZ - bot.entity.position.z);
                if (occDir) {
                    return { dir: occDir, jukeTriggered, shieldBurstMs, drawTicks: drawInfo.drawTicks, occlusion: true };
                }
            }
        }
    }

    const dir = computeRangedStrafeDir(bot, shooter, strafeState, now);
    return { dir, jukeTriggered, shieldBurstMs, drawTicks: drawInfo.drawTicks, occlusion: false };
}

/**
 * Выполняет короткий безопасный манс в направлении `dir` с контролем обрывов, лавы и прыжком через 1-блочный уступ.
 */
export async function safeCombatMove(bot, dir, durationMs = 230, setCtrl = null, opts = {}) {
    if (!dir || !bot?.entity?.position) return false;
    const ctrl = setCtrl || ((b, k, v) => b.setControlState?.(k, v));
    const useSprint = Boolean(opts.sprint);
    const jumpIfBlocked = opts.jumpIfBlocked !== false;

    bot.pathfinder?.setGoal?.(null);
    ctrl(bot, 'sprint', useSprint);
    try {
        await bot.look?.(dir.yaw, 0, true);
    } catch {
        // ignore
    }

    const checkOneBlockStep = () => {
        if (!jumpIfBlocked || typeof bot.blockAt !== 'function' || !bot.entity.position.offset) return false;
        const feet = bot.blockAt(bot.entity.position.offset(dir.dx * 0.9, 0, dir.dz * 0.9));
        const head = bot.blockAt(bot.entity.position.offset(dir.dx * 0.9, 1.1, dir.dz * 0.9));
        const aboveSelf = bot.blockAt(bot.entity.position.offset(0, 2.0, 0));
        return !isAirLike(feet) && isSolidFloor(feet) && isAirLike(head) && isAirLike(aboveSelf);
    };

    try {
        const deadline = Date.now() + durationMs;
        ctrl(bot, 'forward', true);
        if (checkOneBlockStep()) ctrl(bot, 'jump', true);
        while (Date.now() < deadline && !bot.interrupt_code) {
            if (!isSafeCombatStep(bot, dir.dx, dir.dz)) {
                break;
            }
            if (checkOneBlockStep()) ctrl(bot, 'jump', true);
            await new Promise(r => setTimeout(r, 55));
        }
        return true;
    } finally {
        ctrl(bot, 'forward', false);
        ctrl(bot, 'sprint', false);
        if (!bot.entity?.isInWater) ctrl(bot, 'jump', false);
    }
}

/**
 * Резкий спринт-рывок к точке перехвата `targetPos` с разворотом к стрелку (`facePos`) и поднятием щита.
 */
export async function sprintInterceptPosition(bot, targetPos, facePos, setCtrl = null, opts = {}) {
    if (!bot?.entity?.position || !targetPos) return { reached: false, blocked: false, shieldRaised: false };
    const ctrl = setCtrl || ((b, k, v) => b.setControlState?.(k, v));
    const maxMs = opts.maxMs ?? 340;
    const stopDist = opts.stopDist ?? 0.55;
    const raiseShield = opts.raiseShield !== false;

    const dx0 = targetPos.x - bot.entity.position.x;
    const dz0 = targetPos.z - bot.entity.position.z;
    const dist0 = Math.hypot(dx0, dz0);

    const lookAtThreat = async () => {
        if (!facePos) return;
        const dxF = facePos.x - bot.entity.position.x;
        const dzF = facePos.z - bot.entity.position.z;
        const dyF = (facePos.y + 1.2) - (bot.entity.position.y + 1.62);
        const horizF = Math.max(0.1, Math.hypot(dxF, dzF));
        try {
            if (typeof bot.look === 'function') {
                await bot.look(Math.atan2(-dxF, -dzF), Math.atan2(dyF, horizF), true);
            } else {
                await bot.lookAt?.(facePos, true);
            }
        } catch {
            // ignore
        }
    };

    const maybeRaiseShield = () => {
        if (!raiseShield || bot.inventory?.slots?.[45]?.name !== 'shield') return false;
        try {
            bot.activateItem?.(true);
            return true;
        } catch {
            return false;
        }
    };

    if (dist0 <= stopDist) {
        ctrl(bot, 'forward', false);
        ctrl(bot, 'sprint', false);
        await lookAtThreat();
        const shieldRaised = maybeRaiseShield();
        return { reached: true, blocked: false, shieldRaised };
    }

    bot.pathfinder?.setGoal?.(null);
    if (opts.dropShieldDuringSprint !== false) {
        try { bot.deactivateItem?.(); } catch { /* ignore */ }
    }

    let blocked = false;
    try {
        const deadline = Date.now() + maxMs;
        while (!bot.interrupt_code && Date.now() < deadline) {
            const cur = bot.entity.position;
            const dx = targetPos.x - cur.x;
            const dz = targetPos.z - cur.z;
            const rem = Math.hypot(dx, dz);
            if (rem <= stopDist) break;

            const ux = dx / rem;
            const uz = dz / rem;
            if (!isSafeCombatStep(bot, ux, uz)) {
                blocked = true;
                break;
            }

            try {
                await bot.look?.(Math.atan2(-dx, -dz), 0, true);
            } catch {
                // ignore
            }
            ctrl(bot, 'forward', true);
            ctrl(bot, 'sprint', true);
            if (typeof bot.blockAt === 'function' && cur.offset) {
                const feet = bot.blockAt(cur.offset(ux * 0.9, 0, uz * 0.9));
                const head = bot.blockAt(cur.offset(ux * 0.9, 1.1, uz * 0.9));
                const aboveSelf = bot.blockAt(cur.offset(0, 2.0, 0));
                if (!isAirLike(feet) && isSolidFloor(feet) && isAirLike(head) && isAirLike(aboveSelf)) {
                    ctrl(bot, 'jump', true);
                } else if (!bot.entity.isInWater) {
                    ctrl(bot, 'jump', false);
                }
            }
            await new Promise(r => setTimeout(r, 40));
        }
    } finally {
        ctrl(bot, 'sprint', false);
        ctrl(bot, 'forward', false);
        if (!bot.entity?.isInWater) ctrl(bot, 'jump', false);
    }

    const finalDist = Math.hypot(targetPos.x - bot.entity.position.x, targetPos.z - bot.entity.position.z);
    const reached = finalDist <= stopDist + 0.15;
    if (reached) {
        await lookAtThreat();
        const shieldRaised = maybeRaiseShield();
        return { reached: true, blocked: false, shieldRaised };
    }
    return { reached: false, blocked, shieldRaised: false };
}

/**
 * Короткий спринт-удар для максимального отбрасывания (против крипера перед отходом).
 */
export async function performSprintKnockbackHit(bot, mob, setCtrl) {
    if (!bot?.entity?.position || !mob?.position || typeof bot.attack !== 'function') return false;
    const ctrl = setCtrl || ((b, k, v) => b.setControlState?.(k, v));
    try {
        await bot.lookAt?.(mob.position.offset(0, (mob.height || 1.7) * 0.72, 0), true);
        ctrl(bot, 'forward', true);
        ctrl(bot, 'sprint', true);
        await new Promise(r => setTimeout(r, 55));
        if (bot.interrupt_code || !bot.entities?.[mob.id]) return false;
        bot.attack(mob);
        bot._lastAttackAt = Date.now();
        return true;
    } catch {
        return false;
    } finally {
        ctrl(bot, 'sprint', false);
        ctrl(bot, 'forward', false);
    }
}

/**
 * Профессиональный баллистический выстрел из лука/арбалета по цели:
 * непрерывный пересчёт упреждения каждые 2 тика во время натяжения + калибровка GlobalBrain.
 */
export async function shootBowAtEntity(bot, mob, setCtrl, opts = {}) {
    if (!bot?.entity?.position || !mob?.position) return false;
    const items = bot.inventory?.items?.() || [];
    const bowCandidates = items.filter(i => i.name === 'bow' || i.name === 'crossbow');
    bowCandidates.sort((a, b) => {
        const ae = (Array.isArray(a.enchants) ? a.enchants.length : 0);
        const be = (Array.isArray(b.enchants) ? b.enchants.length : 0);
        const ar = (a.maxDurability || 384) - (a.durabilityUsed || 0);
        const br = (b.maxDurability || 384) - (b.durabilityUsed || 0);
        if (ar > 10 !== br > 10) return br > 10 ? 1 : -1;
        if (be !== ae) return be - ae;
        return br - ar;
    });
    const bow = bowCandidates[0] || null;
    const offhand = bot.inventory?.slots?.[45];
    const arrowCheck = (i) => i && (i.name === 'arrow' || i.name === 'spectral_arrow' || i.name === 'tipped_arrow');
    const arrow = arrowCheck(offhand) ? offhand : items.find(arrowCheck);
    if (!bow || !arrow) return false;

    const ctrl = setCtrl || ((b, k, v) => b.setControlState?.(k, v));
    bot.pathfinder?.setGoal?.(null);
    ctrl(bot, 'sprint', false);
    ctrl(bot, 'forward', false);

    const predictor = getBowPredictor(bot);
    const brain = opts.brain || getGlobalBrain(bot);
    const cal = brain?.getBowCalibration ? brain.getBowCalibration(mob) : { leadScale: 1.0, gravityBias: 0.0 };
    let lastShotInfo = null;

    const isStaticCrystal = mob.name === 'end_crystal' || mob.name === 'ender_crystal';
    const aimAtMob = async (chargeTicks = 20) => {
        if (!isStaticCrystal) predictor.observe(mob, Date.now());
        // Хитбокс end_crystal 2x2x2 над бедроком: целимся в +1.4, чтобы дуга стрелы не цепляла кромку обсидиановой башни!
        const targetArg = isStaticCrystal ? mob.position.offset(0, 1.4, 0) : mob;
        const shot = solveArrowBallistics(bot.entity.position, targetArg, {
            weaponName: bow.name,
            chargeTicks,
            predictor: isStaticCrystal ? null : predictor,
            mob: isStaticCrystal ? null : mob,
            calibration: isStaticCrystal ? { leadScale: 1.0, gravityBias: 0.0 } : cal,
            bot,
            preferClearArc: isStaticCrystal,
            shooterVel: bot.entity.velocity || null,
        });
        lastShotInfo = shot;
        if (!Number.isFinite(shot?.yaw) || !Number.isFinite(shot?.pitch)) {
            return { ...shot, yaw: bot.entity.yaw || 0, pitch: 0 };
        }
        if (typeof bot.look === 'function') {
            await bot.look(shot.yaw, shot.pitch, true);
        } else {
            await bot.lookAt?.(shot.aimPos, true);
        }
        return shot;
    };

    const cancelBowDraw = () => {
        try {
            const altSlot = ((bot.quickBarSlot ?? 0) + 1) % 9;
            if (typeof bot.setQuickBarSlot === 'function') {
                bot.setQuickBarSlot(altSlot);
            } else {
                bot.deactivateItem?.();
            }
        } catch { /* ignore */ }
    };

    let firedOrCancelled = false;
    try {
        if (bot.heldItem?.name !== bow.name && typeof bot.equip === 'function') {
            await bot.equip(bow, 'hand');
        }
        const initialShot = await aimAtMob(20);
        if (initialShot?.ceilingBlocked && !opts.ignoreCeiling) {
            return false;
        }
        bot.activateItem?.();
        const chargeMs = opts.chargeMs ?? (bow.name === 'crossbow' ? 1300 : 1050);
        const stepMs = opts.stepMs ?? 100; // каждые 2 тика пересчитываем упреждение!
        const t0 = Date.now();
        while (!bot.interrupt_code && bot.entities?.[mob.id] && Date.now() - t0 < chargeMs) {
            if (opts.abortCloseRange && bot.entity?.position && mob.position &&
                bot.entity.position.distanceTo(mob.position) <= Number(opts.abortCloseRange)) {
                cancelBowDraw();
                firedOrCancelled = true;
                return false;
            }
            if (opts.abortAnyHostileRange && bot.entity?.position && bot.entities) {
                const closeLim = Number(opts.abortAnyHostileRange);
                const tooCloseOther = Object.values(bot.entities).some(e =>
                    e && e.id !== bot.entity.id && e.id !== mob.id && e.position && e.isValid !== false &&
                    (e.type === 'hostile' ||
                        ['zombie', 'skeleton', 'creeper', 'spider', 'vindicator', 'pillager', 'drowned', 'husk', 'stray', 'phantom'].includes(e.name) ||
                        (e.name === 'enderman' && (e.metadata?.[17] === true || e.metadata?.[18] === true || bot._lastAttackerId === e.id))) &&
                    bot.entity.position.distanceTo(e.position) <= closeLim
                );
                if (tooCloseOther) {
                    cancelBowDraw();
                    firedOrCancelled = true;
                    return false;
                }
            }
            if (opts.abortOnEndHazard && bot.entity?.position && bot.entities) {
                const endHazard = Object.values(bot.entities).some(e => {
                    if (!e?.position || e.isValid === false) return false;
                    if (e.name === 'area_effect_cloud') {
                        const r = Number(e.radius ?? e.metadata?.[8] ?? e.metadata?.[7] ?? 3.0);
                        return bot.entity.position.distanceTo(e.position) <= (Number.isFinite(r) ? r : 3.0) + 2.5;
                    }
                    if (e.name === 'dragon_fireball') {
                        return bot.entity.position.distanceTo(e.position) <= 16;
                    }
                    return false;
                });
                if (endHazard) {
                    cancelBowDraw();
                    firedOrCancelled = true;
                    return false;
                }
            }
            if (opts.abortOnProjectile !== false) {
                const incoming = detectIncomingProjectileThreat(bot, 16);
                if (incoming && incoming.ttiTicks <= 9) {
                    cancelBowDraw();
                    firedOrCancelled = true;
                    return false;
                }
            }
            await aimAtMob(20);
            await new Promise(r => setTimeout(r, stepMs));
        }
        if (bot.interrupt_code || !bot.entities?.[mob.id]) {
            cancelBowDraw();
            firedOrCancelled = true;
            return false;
        }
        await aimAtMob(20);
        // Ждём 1 физический тик, чтобы пакет поворота ушёл до выпуска стрелы
        await new Promise(r => setTimeout(r, 55));
        bot.deactivateItem?.();
        firedOrCancelled = true;
        if (bow.name === 'crossbow' && !bot.interrupt_code && bot.entities?.[mob.id]) {
            await new Promise(r => setTimeout(r, 60));
            bot.activateItem?.();
            await new Promise(r => setTimeout(r, 60));
            bot.deactivateItem?.();
        }
        bot._lastAttackAt = Date.now();
        if (lastShotInfo && !bot.interrupt_code && opts.trackOutcome !== false) {
            trackArrowAndCalibrate(bot, mob, lastShotInfo, brain);
        }
        return !bot.interrupt_code;
    } catch {
        return false;
    } finally {
        if (!firedOrCancelled) cancelBowDraw();
    }
}
