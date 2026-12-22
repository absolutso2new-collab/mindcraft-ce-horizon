// Отслеживание траектории игрока (шаги, прыжки, приседание, спринт),
// точный физический расчёт прыжков через пропасти с разгона и запрет копания под собой.

import pf from 'mineflayer-pathfinder';
import Vec3 from 'vec3';
import { isSafeCombatStep } from './combat_engine.js';

const { goals } = pf;
const GoalNear = goals.GoalNear;
const GoalFollow = goals.GoalFollow;

const HAZARD_BLOCKS = new Set([
    'lava', 'flowing_lava', 'fire', 'soul_fire', 'magma_block',
    'cactus', 'sweet_berry_bush', 'powder_snow', 'wither_rose',
]);

function isAirLike(blk) {
    if (!blk?.name) return true;
    return blk.name === 'air' || blk.name === 'cave_air' || blk.name === 'void_air';
}

function isSolidSupport(blk) {
    if (!blk?.name) return false;
    if (isAirLike(blk) || HAZARD_BLOCKS.has(blk.name)) return false;
    if (blk.name === 'water' || blk.name === 'flowing_water') return false;
    return blk.boundingBox ? blk.boundingBox === 'block' : true;
}

function getFloorSupportDepth(bot, pos) {
    if (!bot || typeof bot.blockAt !== 'function') return 1;
    const base = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    for (let d = 1; d <= 4; d++) {
        const b = bot.blockAt(base.offset(0, -d, 0));
        if (HAZARD_BLOCKS.has(b?.name)) return 99;
        if (isSolidSupport(b)) return d;
    }
    return 99;
}

/**
 * Проверяет, есть ли впереди по направлению (dx, dz) обрыв глубже 2 блоков или лава/огонь.
 */
export function hasGapAhead(bot, dx, dz) {
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function') return false;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) return false;
    const ux = dx / len;
    const uz = dz / len;
    const pos = bot.entity.position;

    for (const dist of [0.95, 1.55]) {
        const probe = pos.offset(ux * dist, 0, uz * dist);
        const feetBlk = bot.blockAt(probe);
        if (HAZARD_BLOCKS.has(feetBlk?.name)) return true;
        if (isSolidSupport(feetBlk)) continue; // шаг на блок вверх — не обрыв
        const depth = getFloorSupportDepth(bot, probe);
        if (depth > 2) return true;
    }
    return false;
}

/**
 * Пошаговая симуляция баллистики прыжка в Minecraft (тиковая гравитация и воздушное трение).
 */
export function simulateMinecraftJump({
    sprint = true,
    deltaY = 0,
    runupBlocks = 1.4,
    ceilingClearance = 3,
    speedLevel = 0,
    slownessLevel = 0,
    jumpBoostLevel = 0,
    initialHorizSpeed = 0,
} = {}) {
    if (ceilingClearance <= 2 && deltaY > 0.1) {
        return { reachable: false, maxHorizontal: 0, airtimeTicks: 0, peakY: 0, needsSprint: sprint };
    }

    const accelFactor = Math.max(0.35, Math.min(1.0, (Number(runupBlocks) || 0) / 1.4));
    const speedMult = Math.max(0.25, (1 + 0.2 * Math.max(0, Number(speedLevel) || 0)) * Math.max(0.1, 1 - 0.15 * Math.max(0, Number(slownessLevel) || 0)));
    let vy = (ceilingClearance <= 2 ? 0.22 : 0.42) + 0.1 * Math.max(0, Number(jumpBoostLevel) || 0);
    const baseRun = sprint ? 0.30 * accelFactor : 0.215 * accelFactor;
    const initSpeed = Math.max(0, Math.min(0.28, Number(initialHorizSpeed) || 0));
    let vx = (Math.max(baseRun, initSpeed) + (sprint ? 0.20 * accelFactor : 0)) * speedMult;
    const airAccel = (sprint ? 0.026 : 0.02) * speedMult;

    let x = 0;
    let y = 0;
    let peakY = 0;
    let maxHorizontal = 0;
    let airtimeTicks = 0;
    let reachable = deltaY <= 0;

    for (let tick = 1; tick <= 40; tick++) {
        const prevY = y;
        const prevX = x;
        y += vy;
        vy = (vy - 0.08) * 0.98;
        if (y > peakY) peakY = y;

        vx = vx * 0.91 + airAccel;
        x += vx;

        if (vy <= 0 && prevY >= deltaY && y <= deltaY && tick >= 2) {
            const frac = prevY === y ? 1 : (prevY - deltaY) / (prevY - y);
            const crossX = prevX + (x - prevX) * Math.max(0, Math.min(1, frac));
            // Небольшой естественный сдвиг от центра стартового блока до его края
            maxHorizontal = crossX + 0.35;
            airtimeTicks = tick;
            reachable = peakY >= deltaY;
            break;
        }
    }

    if (deltaY > peakY) {
        reachable = false;
    }

    return {
        reachable: Boolean(reachable && maxHorizontal > 0),
        maxHorizontal,
        airtimeTicks,
        peakY,
        needsSprint: Boolean(sprint),
    };
}

/**
 * Рассчитывает оптимальный физический прыжок через пропасть в направлении `targetPos`:
 * проверяет сектор углов, потолок, разгон сзади и запас дальности по баллистике.
 */
function readEffectLevel(effects, idsOrNames) {
    if (!effects) return 0;
    const list = Array.isArray(effects) ? effects : Object.values(effects);
    let maxLvl = 0;
    for (const ef of list) {
        if (!ef) continue;
        const idMatch = idsOrNames.includes(ef.id);
        const nameLow = String(ef.name || '').toLowerCase();
        const nameMatch = idsOrNames.some(k => typeof k === 'string' && nameLow.includes(k));
        if (idMatch || nameMatch) {
            const lvl = Number(ef.amplifier ?? 0) + 1;
            if (lvl > maxLvl) maxLvl = lvl;
        }
    }
    return maxLvl;
}

export function planPhysicsParkourJump(bot, targetPos) {
    if (!bot?.entity?.position || typeof bot.blockAt !== 'function' || !targetPos) return null;
    const pos = bot.entity.position;
    const dxToTarget = targetPos.x - pos.x;
    const dzToTarget = targetPos.z - pos.z;
    const targetHoriz = Math.hypot(dxToTarget, dzToTarget);
    if (targetHoriz < 1.2) return null;

    const speedLevel = readEffectLevel(bot.entity.effects, [1, 'speed']);
    const slownessLevel = readEffectLevel(bot.entity.effects, [2, 'slowness']);
    const jumpBoostLevel = readEffectLevel(bot.entity.effects, [8, 'jump_boost', 'jump']);
    const velX = Number(bot.entity.velocity?.x || 0);
    const velZ = Number(bot.entity.velocity?.z || 0);

    const baseAngle = Math.atan2(dzToTarget, dxToTarget);
    const sectorDeg = [0, 12, -12, 24, -24, 36, -36];
    let bestPlan = null;
    let bestScore = Infinity;

    for (const deg of sectorDeg) {
        const rad = baseAngle + (deg * Math.PI) / 180;
        const ux = Math.cos(rad);
        const uz = Math.sin(rad);

        // Проверяем твёрдость опоры под самим ботом и доступную длину разгона позади
        let runupBlocks = 0.25;
        let runupPos = new Vec3(pos.x, pos.y, pos.z);
        for (const backDist of [0.6, 1.1, 1.5]) {
            const backProbe = pos.offset(-ux * backDist, 0, -uz * backDist);
            const feetBlk = bot.blockAt(backProbe);
            const headBlk = bot.blockAt(backProbe.offset(0, 1.1, 0));
            const supportBlk = bot.blockAt(backProbe.offset(0, -1, 0));
            if (isAirLike(feetBlk) && isAirLike(headBlk) && isSolidSupport(supportBlk)) {
                runupBlocks = backDist;
                runupPos = new Vec3(backProbe.x, Math.floor(pos.y), backProbe.z);
            } else {
                break;
            }
        }

        // Высота потолка над точкой старта и началом траектории (проверка head-hitter)
        let ceilingClearance = 3;
        for (const fDist of [0, 0.9, 1.8]) {
            const lowCeil = bot.blockAt(pos.offset(ux * fDist, 2.05, uz * fDist));
            if (isSolidSupport(lowCeil)) {
                ceilingClearance = 2;
                break;
            }
        }

        // Поиск твёрдого края / блока приземления по лучу
        for (let dist = 1.9; dist <= 4.7; dist += 0.4) {
            const landX = Math.floor(pos.x + ux * dist) + 0.5;
            const landZ = Math.floor(pos.z + uz * dist) + 0.5;
            for (const dy of [-2, -1, 0, 1]) {
                const landY = Math.floor(pos.y) + dy;
                const floorBlk = bot.blockAt(new Vec3(Math.floor(landX), landY - 1, Math.floor(landZ)));
                const bodyBlk = bot.blockAt(new Vec3(Math.floor(landX), landY, Math.floor(landZ)));
                const headBlk = bot.blockAt(new Vec3(Math.floor(landX), landY + 1, Math.floor(landZ)));

                if (!isSolidSupport(floorBlk) || !isAirLike(bodyBlk) || !isAirLike(headBlk)) continue;

                // Проверяем, что перед прыжком действительно есть разрыв (не просто ровный пол под ногами)
                const midSupport = getFloorSupportDepth(bot, pos.offset(ux * Math.min(1.4, dist * 0.45), 0, uz * Math.min(1.4, dist * 0.45)));
                const horizDist = Math.hypot(landX - pos.x, landZ - pos.z);
                if (midSupport <= 1 && dy <= 0 && horizDist < 2.2) continue;

                const deltaY = landY - Math.floor(pos.y);
                const initialHorizSpeed = Math.max(0, velX * ux + velZ * uz);
                const simWalk = simulateMinecraftJump({ sprint: false, deltaY, runupBlocks, ceilingClearance, speedLevel, slownessLevel, jumpBoostLevel, initialHorizSpeed });
                const simSprint = simulateMinecraftJump({ sprint: true, deltaY, runupBlocks, ceilingClearance, speedLevel, slownessLevel, jumpBoostLevel, initialHorizSpeed });

                let chosenSim = null;
                if (simWalk.reachable && horizDist <= simWalk.maxHorizontal - 0.35) {
                    chosenSim = simWalk;
                } else if (simSprint.reachable && horizDist <= simSprint.maxHorizontal - 0.35) {
                    chosenSim = simSprint;
                }
                if (!chosenSim) continue;

                const landPos = new Vec3(landX, landY, landZ);
                const distToTargetAfter = Math.hypot(targetPos.x - landX, targetPos.z - landZ);
                if (distToTargetAfter >= targetHoriz - 0.5) continue; // прыжок должен приближать к цели

                const score = distToTargetAfter + Math.abs(deg) * 0.04 + (chosenSim.needsSprint ? 0.15 : 0);
                if (score < bestScore) {
                    bestScore = score;
                    const takeoffPos = new Vec3(pos.x + ux * 0.35, pos.y, pos.z + uz * 0.35);
                    bestPlan = {
                        landPos,
                        takeoffPos,
                        runupPos,
                        yaw: Math.atan2(-(landX - pos.x), -(landZ - pos.z)),
                        horizontalDist: horizDist,
                        deltaY,
                        needsSprint: chosenSim.needsSprint,
                        needsRunup: Boolean(chosenSim.needsSprint && runupBlocks >= 0.6),
                        airtimeTicks: chosenSim.airtimeTicks || 12,
                        ceilingClearance,
                        sim: chosenSim,
                    };
                }
            }
        }
    }

    return bestPlan;
}

/**
 * Исполняет расчётный паркур-прыжок через пропасть с разгоном и курсом на `plan.yaw`.
 * НИКОГДА не копает блоки.
 */
export async function executePhysicsParkourJump(bot, plan, setCtrl) {
    if (!bot?.entity?.position || !plan) return false;
    const ctrl = setCtrl || ((b, k, v) => b.setControlState?.(k, v));

    bot.pathfinder?.setGoal?.(null);
    ctrl(bot, 'sneak', false);
    ctrl(bot, 'jump', false);
    ctrl(bot, 'sprint', false);
    ctrl(bot, 'forward', false);

    try {
        // 1. Разгон назад к runupPos, если нужен спринт и позади есть твёрдый пол
        if (plan.needsRunup && plan.runupPos) {
            const distBack = bot.entity.position.distanceTo(plan.runupPos);
            if (distBack > 0.35 && distBack < 2.2) {
                const backYaw = Math.atan2(
                    -(plan.runupPos.x - bot.entity.position.x),
                    -(plan.runupPos.z - bot.entity.position.z)
                );
                await bot.look?.(backYaw, 0, true);
                ctrl(bot, 'forward', true);
                const runupStart = Date.now();
                while (!bot.interrupt_code && Date.now() - runupStart < 320) {
                    if (bot.entity.position.distanceTo(plan.runupPos) <= 0.45) break;
                    await new Promise(r => setTimeout(r, 40));
                }
                ctrl(bot, 'forward', false);
            }
        }

        // 2. Разворот под точный угол приземления и разгон к краю
        await bot.look?.(plan.yaw, 0, true);
        ctrl(bot, 'forward', true);
        if (plan.needsSprint) ctrl(bot, 'sprint', true);

        const sprintStart = Date.now();
        const runupMs = plan.needsSprint ? 190 : 80;
        while (!bot.interrupt_code && Date.now() - sprintStart < runupMs) {
            if (getFloorSupportDepth(bot, bot.entity.position) > 2) break; // достигли самого края — прыгаем немедленно!
            await new Promise(r => setTimeout(r, 35));
        }

        // 3. Прыжок с края и удержание курса в воздухе
        ctrl(bot, 'jump', true);
        const airStart = Date.now();
        const maxAirMs = Math.min(950, Math.max(320, (plan.airtimeTicks + 4) * 50));
        let leftGround = false;

        while (!bot.interrupt_code && Date.now() - airStart < maxAirMs) {
            await new Promise(r => setTimeout(r, 40));
            if (!bot.entity.onGround) {
                leftGround = true;
                ctrl(bot, 'jump', false);
            } else if (leftGround) {
                break; // Приземлились
            } else if (Date.now() - airStart >= 140) {
                ctrl(bot, 'jump', false);
            }
        }

        return true;
    } catch {
        return false;
    } finally {
        ctrl(bot, 'jump', false);
        ctrl(bot, 'sprint', false);
        ctrl(bot, 'forward', false);
    }
}

function getTrackerMap(bot) {
    if (!bot) return null;
    if (!(bot._horizonMotionTracker instanceof Map)) {
        bot._horizonMotionTracker = new Map();
    }
    return bot._horizonMotionTracker;
}

/**
 * Записывает хлебные крошки движения и прыжков игроков (не чаще 1 раза в ~90 мс).
 */
export function recordPlayerMotionTick(bot, now = Date.now()) {
    if (!bot?.players) return;
    if (now >= (bot._lastMotionTickAt || 0) && now - (bot._lastMotionTickAt || 0) < 100) return;
    bot._lastMotionTickAt = now;
    const tracker = getTrackerMap(bot);

    for (const uname in bot.players) {
        if (!uname || uname === bot.username) continue;
        const pdata = bot.players[uname];
        const entity = pdata?.entity;
        const pos = entity?.position;
        if (!pos) continue;

        let entry = tracker.get(uname);
        if (!entry) {
            entry = {
                breadcrumbs: [],
                lastPos: { x: pos.x, y: pos.y, z: pos.z },
                lastOnGround: entity.onGround ?? true,
                lastSampleAt: 0,
            };
            tracker.set(uname, entry);
        }

        if (now - entry.lastSampleAt < 90) continue;

        const prevPos = entry.lastPos;
        const dy = pos.y - prevPos.y;
        const horizMove = Math.hypot(pos.x - prevPos.x, pos.z - prevPos.z);
        const velY = entity.velocity?.y;
        const onGround = entity.onGround ?? true;

        const jumped = Boolean(
            (entry.lastOnGround && !onGround && dy > 0.08) ||
            (velY != null && velY > 0.22 && dy >= 0) ||
            (dy >= 0.42 && dy <= 1.35)
        );
        const sneaking = Boolean(
            (((entity.metadata?.[0] ?? 0) & 0x02) !== 0) ||
            entity.isSneaking ||
            entity.crouching
        );
        const sprinting = Boolean(
            (((entity.metadata?.[0] ?? 0) & 0x08) !== 0) ||
            entity.isSprinting ||
            horizMove > 0.24
        );

        const lastWp = entry.breadcrumbs[entry.breadcrumbs.length - 1];
        const distFromWp = lastWp
            ? Math.hypot(pos.x - lastWp.x, pos.z - lastWp.z)
            : Infinity;
        const dyFromWp = lastWp ? Math.abs(pos.y - lastWp.y) : Infinity;

        if (!lastWp || jumped || distFromWp >= 0.85 || dyFromWp >= 0.45) {
            if (jumped && lastWp && distFromWp < 1.4) {
                lastWp.jumpLaunch = true;
            }
            entry.breadcrumbs.push({
                x: pos.x,
                y: pos.y,
                z: pos.z,
                yaw: entity.yaw || 0,
                jumped,
                jumpLaunch: false,
                sneaking,
                sprinting,
                onGround: Boolean(onGround),
                ts: now,
            });
        }

        entry.lastPos = { x: pos.x, y: pos.y, z: pos.z };
        entry.lastOnGround = Boolean(onGround);
        entry.lastSampleAt = now;

        while (
            entry.breadcrumbs.length > 0 &&
            (entry.breadcrumbs.length > 100 || now - entry.breadcrumbs[0].ts > 45000)
        ) {
            entry.breadcrumbs.shift();
        }
    }
}

export function getPlayerTrail(bot, playerName) {
    const tracker = getTrackerMap(bot);
    return tracker?.get(playerName)?.breadcrumbs || [];
}

/**
 * Очищает устаревшие (> 3 сек) точки следа и точки, которые находятся дальше от игрока,
 * чем сам бот, чтобы при старте следования бот сразу шёл к игроку, а не назад.
 */
export function pruneStaleTrailForFollow(bot, playerName, now = Date.now()) {
    const trail = getPlayerTrail(bot, playerName);
    if (trail.length === 0) return;
    const playerPos = bot?.players?.[playerName]?.entity?.position;
    const botPos = bot?.entity?.position;
    const botDistToPlayer = playerPos && botPos ? botPos.distanceTo(playerPos) : Infinity;

    const kept = trail.filter(wp => {
        if (now - wp.ts > 3000) return false;
        if (playerPos && botPos) {
            const wpDist = Math.hypot(wp.x - playerPos.x, wp.y - playerPos.y, wp.z - playerPos.z);
            if (wpDist > botDistToPlayer + 1.0) return false;
        }
        return true;
    });
    trail.length = 0;
    trail.push(...kept);
}

/**
 * Снимает пройденные точки и возвращает следующую целевую точку следа игрока + флаги прыжка/спринта/приседания.
 */
export function advanceAndPickTrailWaypoint(bot, playerName, followDist = 3, now = Date.now()) {
    if (!bot?.entity?.position) return null;
    const botPos = bot.entity.position;
    const playerEntity = bot.players?.[playerName]?.entity;
    const distToPlayer = playerEntity?.position ? botPos.distanceTo(playerEntity.position) : Infinity;
    if (distToPlayer <= followDist + 0.8) {
        return null;
    }

    const trail = getPlayerTrail(bot, playerName);
    while (trail.length > 0) {
        const head = trail[0];
        if (now - head.ts > 45000) {
            trail.shift();
            continue;
        }
        const horiz = Math.hypot(head.x - botPos.x, head.z - botPos.z);
        const dy = Math.abs(head.y - botPos.y);
        const isJumpWp = Boolean(head.jumped || head.jumpLaunch);
        const passed = isJumpWp
            ? (horiz <= 0.65 && dy <= 0.55)
            : (horiz <= 1.15 && dy <= 0.65);
        if (passed) {
            trail.shift();
            continue;
        }
        // Если бот уже находится ближе к следующей точке следа (перепрыгнул/обогнал старую) — не возвращаемся назад
        if (!isJumpWp && trail.length > 1) {
            const next = trail[1];
            const distHead = Math.hypot(head.x - botPos.x, head.y - botPos.y, head.z - botPos.z);
            const distNext = Math.hypot(next.x - botPos.x, next.y - botPos.y, next.z - botPos.z);
            if (distNext < distHead && distNext <= 2.4 && head.y <= botPos.y + 0.45) {
                trail.shift();
                continue;
            }
        }
        break;
    }

    if (trail.length === 0) {
        if (!playerEntity?.position) return null;
        return {
            waypoint: {
                x: playerEntity.position.x,
                y: playerEntity.position.y,
                z: playerEntity.position.z,
                jumped: false,
                jumpLaunch: false,
                sneaking: Boolean(playerEntity.isSneaking || (((playerEntity.metadata?.[0] ?? 0) & 0x02) !== 0)),
                sprinting: distToPlayer > 7.5,
            },
            nextWaypoint: null,
            remainingCount: 0,
            shouldJump: false,
            shouldSneak: false,
            shouldSprint: distToPlayer > 7.5,
        };
    }

    const waypoint = trail[0];
    const nextWaypoint = trail[1] || null;
    const horizDist = Math.hypot(waypoint.x - botPos.x, waypoint.z - botPos.z);
    const shouldJump = Boolean(
        !waypoint.jumpAttempted &&
        (waypoint.jumpLaunch || waypoint.jumped) &&
        horizDist <= 2.0
    );
    const hasUpcomingJump = trail.some(w => (w.jumpLaunch || w.jumped) && !w.jumpAttempted);

    return {
        waypoint,
        nextWaypoint,
        remainingCount: trail.length,
        hasUpcomingJump,
        shouldJump,
        shouldSneak: Boolean(waypoint.sneaking),
        shouldSprint: Boolean(!waypoint.sneaking && (waypoint.sprinting || distToPlayer > 7.5)),
    };
}

/**
 * Возвращает true, если бот заперт в замкнутой яме (проверяется 3D BFS до 32 узлов без копки),
 * а не на открытой лестнице, склоне или краю пропасти.
 */
export function isTrulyTrappedInPit(bot, targetY) {
    if (!bot?.entity?.position || targetY == null) return false;
    const pos = bot.entity.position;
    if (targetY - pos.y < 1.9) return false;
    if (typeof bot.blockAt !== 'function') return false;

    const start = new Vec3(Math.floor(pos.x), Math.floor(pos.y), Math.floor(pos.z));
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    let blockedSides = 0;
    for (const [dx, dz] of dirs) {
        const leg = bot.blockAt(start.offset(dx, 0, dz));
        const head = bot.blockAt(start.offset(dx, 1, dz));
        const upper = bot.blockAt(start.offset(dx, 2, dz));
        const wallOrHazard =
            HAZARD_BLOCKS.has(leg?.name) ||
            (isSolidSupport(leg) && (isSolidSupport(head) || isSolidSupport(upper)));
        if (wallOrHazard) blockedSides++;
    }

    const startFloor = bot.blockAt(start.offset(0, -1, 0));
    const hasFloorSupport = isSolidSupport(startFloor);
    // Совместимость со старыми моками без замоканного пола под ногами
    if (!hasFloorSupport) {
        return blockedSides >= 3;
    }

    const key = (p) => `${p.x},${p.y},${p.z}`;
    const isPassableCell = (p) => {
        const feet = bot.blockAt(p);
        const head = bot.blockAt(p.offset(0, 1, 0));
        if (HAZARD_BLOCKS.has(feet?.name) || HAZARD_BLOCKS.has(head?.name)) return false;
        if (isSolidSupport(feet) || isSolidSupport(head)) return false;
        const floor = bot.blockAt(p.offset(0, -1, 0));
        return isSolidSupport(floor);
    };

    const queue = [start];
    const visited = new Set([key(start)]);
    const goalFloorY = Math.floor(targetY) - 0.5;

    const maxBfsNodes = 64;
    while (queue.length > 0 && visited.size <= maxBfsNodes) {
        const cur = queue.shift();
        if (cur.y >= goalFloorY) return false;
        if (Math.hypot(cur.x - start.x, cur.z - start.z) >= 3.1 && cur.y >= start.y - 1) {
            return false;
        }

        for (const [dx, dz] of dirs) {
            for (const dy of [1, 0, -1]) {
                const next = cur.offset(dx, dy, dz);
                const nk = key(next);
                if (visited.has(nk)) continue;

                if (dy === 1) {
                    const overStart = bot.blockAt(cur.offset(0, 2, 0));
                    if (isSolidSupport(overStart)) continue;
                } else if (dy === -1) {
                    const dropHead = bot.blockAt(cur.offset(dx, 1, dz));
                    if (isSolidSupport(dropHead)) continue;
                }

                if (!isPassableCell(next)) continue;
                visited.add(nk);
                queue.push(next);
                if (visited.size >= maxBfsNodes) break;
            }
            if (visited.size >= maxBfsNodes) break;
        }
    }

    return true;
}

/**
 * Один безопасный шаг следования за игроком:
 * - записывает и идёт по следу игрока;
 * - при пропасти перепрыгивает с разгона по физике (угол + спринт + потолок);
 * - повторяет прыжки и приседания игрока;
 * - НИКОГДА не ставит `canDig: true` или `allow1by1towers: true`.
 */
export async function stepAlongPlayerTrail(bot, playerName, followDist = 3, opts = {}) {
    if (!bot?.entity?.position) return { mode: 'idle' };
    const now = Date.now();
    const setCtrl = opts.setCtrl || ((b, k, v) => b.setControlState?.(k, v));
    const createMovements = opts.createMovements || (() => ({
        canDig: false,
        allow1by1towers: false,
        allowParkour: true,
        canOpenDoors: true,
    }));
    const state = opts.state || { lastSig: '', lastAt: 0 };

    recordPlayerMotionTick(bot, now);
    const picked = advanceAndPickTrailWaypoint(bot, playerName, followDist, now);
    const entity = bot.players?.[playerName]?.entity;

    if (!picked) {
        if (!bot._horizonStealthMode) setCtrl(bot, 'sneak', false);
        if (state.lastSig !== 'idle') {
            bot.pathfinder?.setGoal?.(null);
            state.lastSig = 'idle';
            state.lastAt = now;
        }
        return { mode: 'idle' };
    }

    const { waypoint, nextWaypoint, shouldJump, shouldSprint } = picked;
    const lookTarget = nextWaypoint || waypoint;
    const dx = lookTarget.x - bot.entity.position.x;
    const dz = lookTarget.z - bot.entity.position.z;
    const distToPlayer = entity?.position ? bot.entity.position.distanceTo(entity.position) : Infinity;
    const gapAhead = hasGapAhead(bot, dx, dz);
    const stepRise = Math.max(waypoint.y, nextWaypoint?.y ?? waypoint.y) - bot.entity.position.y;

    // 1. При реальной пропасти впереди — физический прыжок с разгона с учётом угла и потолка (отключён в стелсе)
    const pathMoving = Boolean(bot.pathfinder?.isMoving?.());
    if (!bot._horizonStealthMode &&
        (opts.forceGapJump || (shouldJump && !pathMoving)) &&
        now - (state.lastPhysicsJumpAt || 0) >= 3200 &&
        gapAhead) {
        const jumpTarget = entity?.position || lookTarget;
        const plan = planPhysicsParkourJump(bot, jumpTarget);
        if (plan) {
            state.lastSig = '';
            state.lastPhysicsJumpAt = now;
            if (waypoint) waypoint.jumpAttempted = true;
            const ok = await executePhysicsParkourJump(bot, plan, setCtrl);
            return { mode: ok ? 'physics_jump' : 'gap_wait', plan };
        }
    }

    // 2. Повторяем прыжок игрока ТОЛЬКО если pathfinder не в процессе шага, перед подъёмом (>=0.45 бл.) или разрывом
    const jumpHasObstacle = Boolean(opts.allowMimicJump || gapAhead || stepRise >= 0.45);
    if (!bot._horizonStealthMode &&
        shouldJump &&
        (!pathMoving || opts.allowMimicJump) &&
        jumpHasObstacle &&
        !waypoint.jumpAttempted &&
        bot.entity.onGround &&
        now - (state.lastMimicJumpAt || 0) >= 1800 &&
        isSafeCombatStep(bot, dx, dz)) {
        waypoint.jumpAttempted = true;
        state.lastMimicJumpAt = now;
        const trail = getPlayerTrail(bot, playerName);
        if (trail[0] === waypoint) trail.shift();
        while (trail.length > 0 && trail[0].jumped && !trail[0].onGround) {
            trail[0].jumpAttempted = true;
            trail.shift();
        }

        bot.pathfinder?.setGoal?.(null);
        state.lastSig = '';
        const jumpYaw = Math.atan2(-dx, -dz);
        try {
            await bot.look?.(jumpYaw, 0, true);
        } catch {
            // ignore mock look
        }
        setCtrl(bot, 'sneak', false);
        setCtrl(bot, 'forward', true);
        if (shouldSprint) setCtrl(bot, 'sprint', true);
        setCtrl(bot, 'jump', true);
        await new Promise(r => setTimeout(r, 120));
        setCtrl(bot, 'jump', false);

        // Продолжаем движение вперёд в полёте до приземления (~260 мс макс)
        const landStart = Date.now();
        while (!bot.interrupt_code && Date.now() - landStart < 260) {
            await new Promise(r => setTimeout(r, 45));
            if (bot.entity.onGround && Date.now() - landStart >= 90) break;
        }
        setCtrl(bot, 'sprint', false);
        setCtrl(bot, 'forward', false);
        return { mode: 'mimic_jump', waypoint };
    }

    // 3. Основная ходьба: плавный прямой GoalFollow за видимым игроком (без зигзагов по 0.85м крошкам!);
    // В стелс-режиме удерживаем sneak и запрещаем sprint/parkour
    const stealth = Boolean(bot._horizonStealthMode);
    if (stealth) {
        bot._horizonAllowSneak = true;
        setCtrl(bot, 'sprint', false);
        if (!bot.vehicle) setCtrl(bot, 'sneak', true);
    } else {
        setCtrl(bot, 'sneak', false);
    }

    if (stealth) state.sprinting = false;
    else if (distToPlayer > 4.2) state.sprinting = true;
    else if (distToPlayer < 2.6) state.sprinting = false;
    const stableSprint = stealth ? false : Boolean(state.sprinting);

    const useFollowGoal = Boolean(entity);
    const sig = useFollowGoal
        ? `follow:${entity.id ?? playerName}:${stableSprint ? 1 : 0}:${stealth ? 1 : 0}`
        : `trail:${Math.round(waypoint.x)}:${Math.round(waypoint.y)}:${Math.round(waypoint.z)}:${stableSprint ? 1 : 0}:${stealth ? 1 : 0}`;
    const goalMissingOrStopped = Boolean(
        bot.pathfinder &&
        !pathMoving &&
        now - (state.lastAt || 0) >= 650
    );
    if (sig !== state.lastSig || goalMissingOrStopped) {
        const movements = createMovements({
            canDig: false,
            allowPlace: false,
            allow1by1towers: false,
            allowParkour: !stealth,
            canOpenDoors: true,
            allowSprinting: stableSprint,
        });
        bot.pathfinder?.setMovements?.(movements);
        if (useFollowGoal) {
            bot.pathfinder?.setGoal?.(new GoalFollow(entity, followDist), true);
        } else {
            bot.pathfinder?.setGoal?.(new GoalNear(waypoint.x, waypoint.y, waypoint.z, 1.3), true);
        }
        state.lastSig = sig;
        state.lastAt = now;
    }

    return { mode: 'pathfind', waypoint };
}
