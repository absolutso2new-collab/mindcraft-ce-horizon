// Профессиональный баллистический снайперский модуль для лука и арбалета:
// - TargetMotionPredictor: 8-тиковый кольцевой буфер кинематики (скорость, угловая скорость omega, jitter, centroid blending)
// - solveArrowBallistics: точная 3-проходная баллистика (drag=0.99, g=0.05/тик) + raycast потолка пещеры
// - trackArrowAndCalibrate: самообучение leadScale и gravityBias в GlobalBrain на промахах и попаданиях

import Vec3 from 'vec3';
import { getGlobalBrain } from './global_brain.js';

function isAirOrTransparent(blk) {
    if (!blk?.name) return true;
    return blk.name === 'air' || blk.name === 'cave_air' || blk.name === 'void_air' ||
        blk.boundingBox !== 'block';
}

/**
 * Трекер кинематики цели на кольцевом буфере из 8 замеров без лишних аллокаций.
 */
export class TargetMotionPredictor {
    constructor(maxSamples = 8) {
        this.maxSamples = maxSamples;
        this.tracks = new Map();
    }

    observe(mob, now = Date.now()) {
        if (mob?.id == null || !mob?.position) return null;
        let rec = this.tracks.get(mob.id);
        if (!rec) {
            rec = { samples: [], lastAt: 0 };
            this.tracks.set(mob.id, rec);
        }
        const prev = rec.samples[rec.samples.length - 1];
        if (prev && now - prev.t < 15 &&
            Math.abs(mob.position.x - prev.x) < 1e-4 &&
            Math.abs(mob.position.y - prev.y) < 1e-4 &&
            Math.abs(mob.position.z - prev.z) < 1e-4) {
            return rec;
        }
        rec.samples.push({
            x: mob.position.x,
            y: mob.position.y,
            z: mob.position.z,
            t: now,
        });
        if (rec.samples.length > this.maxSamples) {
            rec.samples.shift();
        }
        rec.lastAt = now;
        if (this.tracks.size > 64) {
            for (const [id, entry] of this.tracks.entries()) {
                if (now - entry.lastAt > 15_000) this.tracks.delete(id);
            }
        }
        return rec;
    }

    getKinematics(mob) {
        const rec = mob?.id != null ? this.tracks.get(mob.id) : null;
        const samples = rec?.samples;
        if (!samples || samples.length < 2) {
            const v = mob?.velocity;
            const vx = Number(v?.x || 0);
            const vy = Number(v?.y || 0);
            const vz = Number(v?.z || 0);
            return { vx, vy, vz, speed: Math.hypot(vx, vz), omega: 0, jitter: 0 };
        }

        const first = samples[0];
        const last = samples[samples.length - 1];
        const startIdx = Math.max(0, samples.length - 4);
        const winStart = samples[startIdx];
        const dtWinTicks = Math.max(0.5, (last.t - winStart.t) / 50);
        const vx = (last.x - winStart.x) / dtWinTicks;
        const vy = (last.y - winStart.y) / dtWinTicks;
        const vz = (last.z - winStart.z) / dtWinTicks;
        const speed = Math.hypot(vx, vz);

        let omegaSum = 0;
        let absTurnSum = 0;
        let netPathLen = 0;
        let stepCount = 0;
        let prevHeading = null;

        for (let i = 1; i < samples.length; i++) {
            const a = samples[i - 1];
            const b = samples[i];
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const seg = Math.hypot(dx, dz);
            netPathLen += seg;
            if (seg > 0.02) {
                const heading = Math.atan2(dz, dx);
                if (prevHeading != null) {
                    let dAng = heading - prevHeading;
                    while (dAng > Math.PI) dAng -= Math.PI * 2;
                    while (dAng < -Math.PI) dAng += Math.PI * 2;
                    const dtStep = Math.max(0.5, (b.t - a.t) / 50);
                    omegaSum += dAng / dtStep;
                    absTurnSum += Math.abs(dAng);
                    stepCount++;
                }
                prevHeading = heading;
            }
        }
        const omega = stepCount > 0 ? omegaSum / stepCount : 0;

        const chord = Math.hypot(last.x - first.x, last.z - first.z);
        const detourRatio = netPathLen > 0.1 ? Math.max(0, 1 - chord / netPathLen) : 0;
        const avgTurn = stepCount > 0 ? absTurnSum / stepCount : 0;
        const jitter = Math.max(0, Math.min(1, detourRatio * 1.6 + Math.min(0.6, avgTurn / 1.5)));

        return { vx, vy, vz, speed, omega, jitter };
    }

    /**
     * Прогноз позиции цели через tTicks (учитывая дугу omega, демпфирование зигзага и рельеф).
     */
    predictPosition(mob, tTicks, bot = null, opts = {}) {
        const mobName = String(mob?.name || '').toLowerCase();
        // По dragon.rs:596-600 хитбокс body (5x3x5) лежит от p.y до p.y+3.0 (центр +1.5),
        // а НЕ height*0.62 = +4.96 (где пустой воздух над спиной дракона!)
        const aimH = mobName === 'ender_dragon'
            ? 1.5
            : (mobName === 'ghast' ? (mob.height || 4) * 0.45 : (mob?.height || 1.8) * 0.62);
        if (!mob?.position) return null;
        const T = Math.max(0, Math.min(60, Number(tTicks) || 0));
        const leadScale = Number.isFinite(opts.leadScale) ? opts.leadScale : 1.0;
        const kin = this.getKinematics(mob);
        const BABY_META_MOBS = new Set(['zombie', 'husk', 'drowned', 'zombie_villager', 'zombified_piglin']);
        const isBaby = Boolean(mob.isBaby || (BABY_META_MOBS.has(mobName) && mob.metadata?.[16] === true) || (mobName === 'piglin' && mob.metadata?.[17] === true));
        const isAirborne = ['ghast', 'blaze', 'phantom', 'vex', 'breeze', 'ender_dragon', 'wither', 'bee', 'parrot', 'bat'].includes(String(mob?.name || '').toLowerCase()) ||
            (mob?.onGround === false && Math.abs(kin.vy) > 0.02);
        const ticksEff = T * leadScale;

        let px = mob.position.x;
        let py = mob.position.y + aimH;
        let pz = mob.position.z;

        if (kin.speed < 0.015 && (!isAirborne || Math.abs(kin.vy) < 0.015) || ticksEff <= 0.1) {
            return new Vec3(px, py, pz);
        }

        let vx = kin.vx;
        let vz = kin.vz;

        // Быстрый виляющий моб (baby zombie): блендим вектор скорости со средним вектором движения на стрелка/хозяина
        if ((isBaby || kin.speed > 0.28) && kin.jitter >= 0.35 && bot?.entity?.position) {
            const toShooterX = bot.entity.position.x - mob.position.x;
            const toShooterZ = bot.entity.position.z - mob.position.z;
            const distS = Math.max(0.5, Math.hypot(toShooterX, toShooterZ));
            const dirSX = (toShooterX / distS) * kin.speed;
            const dirSZ = (toShooterZ / distS) * kin.speed;
            vx = vx * 0.45 + dirSX * 0.55;
            vz = vz * 0.45 + dirSZ * 0.55;
        }

        if (kin.jitter < 0.25 && Math.abs(kin.omega) > 0.002) {
            // Экстраполяция по дуге с затуханием угловой скорости (0.88^t)
            const steps = Math.max(1, Math.round(ticksEff));
            const stepDt = ticksEff / steps;
            let curVx = vx;
            let curVz = vz;
            let curOmega = kin.omega;
            for (let s = 0; s < steps; s++) {
                const rot = curOmega * stepDt;
                const c = Math.cos(rot);
                const si = Math.sin(rot);
                const nx = curVx * c - curVz * si;
                const nz = curVx * si + curVz * c;
                curVx = nx;
                curVz = nz;
                px += curVx * stepDt;
                pz += curVz * stepDt;
                curOmega *= Math.pow(0.88, stepDt);
            }
        } else {
            px += vx * ticksEff;
            pz += vz * ticksEff;
        }

        // Для летающих мобов: полное вертикальное упреждение vy без привязки к земле
        if (isAirborne) {
            py += Math.max(-6, Math.min(6, kin.vy * ticksEff * 0.85));
            return new Vec3(px, py, pz);
        }

        // Привязка высоты к рельефу, если моб бежит вверх по склону
        if (typeof bot?.blockAt === 'function') {
            try {
                const floorNow = bot.blockAt(new Vec3(Math.floor(px), Math.floor(mob.position.y), Math.floor(pz)));
                const headNext = bot.blockAt(new Vec3(Math.floor(px), Math.floor(mob.position.y) + 1, Math.floor(pz)));
                if (floorNow?.boundingBox === 'block' && (!headNext || headNext.boundingBox !== 'block')) {
                    py = Math.floor(mob.position.y) + 1 + aimH;
                } else {
                    py += Math.max(-2, Math.min(2, kin.vy * ticksEff * 0.5));
                }
            } catch {
                // ignore
            }
        }

        return new Vec3(px, py, pz);
    }
}

export function getBowPredictor(bot) {
    if (!bot) return new TargetMotionPredictor();
    if (!bot._horizonBowPredictor) {
        bot._horizonBowPredictor = new TargetMotionPredictor();
    }
    return bot._horizonBowPredictor;
}

/**
 * Симулирует точный полёт стрелы в Minecraft (drag=0.99, gravity=0.05/тик) и возвращает
 * расстояние по горизонтали до точки назначения, вертикальную координату и признак потолка.
 */
export function simulateArrowFlight(shooterEye, yaw, pitch, v0, targetHoriz, shooterVel = null, bot = null, maxTicks = 100) {
    const cosP = Math.cos(pitch);
    const svy = bot?.entity?.onGround === false ? (shooterVel?.y || 0) : 0;
    let vx = -Math.sin(yaw) * cosP * v0 + (shooterVel?.x || 0);
    let vy = Math.sin(pitch) * v0 + svy;
    let vz = -Math.cos(yaw) * cosP * v0 + (shooterVel?.z || 0);

    let px = shooterEye.x;
    let py = shooterEye.y;
    let pz = shooterEye.z;
    let prevHoriz = 0;
    let ceilingBlocked = false;

    for (let tick = 1; tick <= maxTicks; tick++) {
        const prevX = px;
        const prevY = py;
        const prevZ = pz;
        px += vx;
        py += vy;
        pz += vz;
        vx *= 0.99;
        vy = vy * 0.99 - 0.05;
        vz *= 0.99;

        if (typeof bot?.blockAt === 'function') {
            try {
                const blk = bot.blockAt(new Vec3(Math.floor(px), Math.floor(py), Math.floor(pz)));
                if (blk && !isAirOrTransparent(blk)) {
                    ceilingBlocked = true;
                    return { tick, px, py, pz, ceilingBlocked };
                }
            } catch {
                // ignore
            }
        }

        const horiz = Math.hypot(px - shooterEye.x, pz - shooterEye.z);
        if (horiz >= targetHoriz) {
            const frac = Math.max(0, Math.min(1, (targetHoriz - prevHoriz) / Math.max(1e-6, horiz - prevHoriz)));
            return {
                tick: (tick - 1) + frac,
                px: prevX + (px - prevX) * frac,
                py: prevY + (py - prevY) * frac,
                pz: prevZ + (pz - prevZ) * frac,
                ceilingBlocked,
            };
        }
        prevHoriz = horiz;
    }
    return { tick: maxTicks, px, py, pz, ceilingBlocked };
}

/**
 * Решает баллистику стрелы за 3 итерации с учётом предсказанного движения цели и калибровки.
 */
export function solveArrowBallistics(shooterPos, mobOrTargetPos, opts = {}) {
    const bot = opts.bot || null;
    const eyeOff = Math.max(0.5, (bot?.entity?.eyeHeight ?? 1.62) - 0.1);
    const shooterEye = shooterPos.offset ? shooterPos.offset(0, eyeOff, 0) : new Vec3(shooterPos.x, shooterPos.y + eyeOff, shooterPos.z);
    const isCrossbow = opts.weaponName === 'crossbow';
    const chargeTicks = Math.max(4, Math.min(20, Number(opts.chargeTicks ?? 20)));
    const tNorm = chargeTicks / 20;
    const chargeFactor = Math.min(1, (tNorm * tNorm + 2 * tNorm) / 3);
    const v0 = isCrossbow ? 3.15 : 3.0 * chargeFactor;

    const predictor = opts.predictor || null;
    const mob = opts.mob || (mobOrTargetPos?.position ? mobOrTargetPos : null);
    const cal = opts.calibration || { leadScale: 1.0, gravityBias: 0.0 };
    const shooterVel = opts.shooterVel || null;

    const mobAimOff = mob?.name === 'ender_dragon' ? 1.5 : (mob?.height || 1.8) * 0.62;
    let aimPos = mob
        ? (predictor ? predictor.predictPosition(mob, 6, bot, cal) : mob.position.offset(0, mobAimOff, 0))
        : new Vec3(mobOrTargetPos.x, mobOrTargetPos.y, mobOrTargetPos.z);

    let yaw = 0;
    let pitch = 0;
    let flightTicks = 6;
    let ceilingBlocked = false;

    for (let iter = 0; iter < 3; iter++) {
        const dx = aimPos.x - shooterEye.x;
        const dy = aimPos.y - shooterEye.y;
        const dz = aimPos.z - shooterEye.z;
        const horiz = Math.max(0.25, Math.hypot(dx, dz));
        yaw = Math.atan2(-dx, -dz);

        // Устойчивый поиск pitch (перебор + бинарное уточнение; при preferClearArc ищет и навесную дугу до 86° над высокой башней!)
        const basePitch = Math.atan2(dy, horiz);
        const checkBlocksDuringSearch = Boolean(opts.preferClearArc && bot);
        const maxSearchPitch = checkBlocksDuringSearch ? 1.50 : 1.38;
        let bestPitch = Math.max(-1.2, Math.min(maxSearchPitch, basePitch));
        let bestErr = Infinity;
        let bestTicks = 6;
        let foundClear = false;
        let p = -1.2;
        while (p <= maxSearchPitch) {
            const sim = simulateArrowFlight(shooterEye, yaw, p, v0, horiz, shooterVel, checkBlocksDuringSearch ? bot : null, 120);
            const hErr = Math.hypot(sim.px - shooterEye.x, sim.pz - shooterEye.z) - horiz;
            if (!(Math.abs(hErr) > 1.5 && sim.tick >= 120)) {
                const errY = Math.abs(aimPos.y - sim.py);
                const isClear = !sim.ceilingBlocked;
                if (checkBlocksDuringSearch) {
                    if (isClear && errY < 3.5) {
                        if (!foundClear || errY < bestErr) {
                            foundClear = true;
                            bestErr = errY;
                            bestPitch = p;
                            bestTicks = sim.tick;
                        }
                    } else if (!foundClear && errY < bestErr) {
                        bestErr = errY;
                        bestPitch = p;
                        bestTicks = sim.tick;
                    }
                } else if (errY < bestErr) {
                    bestErr = errY;
                    bestPitch = p;
                    bestTicks = sim.tick;
                }
            }
            p += (checkBlocksDuringSearch && p >= 1.15) ? 0.006 : (checkBlocksDuringSearch ? 0.03 : 0.05);
        }
        const halfBracket = (checkBlocksDuringSearch && bestPitch >= 1.15) ? 0.012 : 0.06;
        let lo = Math.max(-1.25, bestPitch - halfBracket);
        let hi = Math.min(1.52, bestPitch + halfBracket);
        const yLo = simulateArrowFlight(shooterEye, yaw, lo, v0, horiz, shooterVel, null, 120).py;
        const yHi = simulateArrowFlight(shooterEye, yaw, hi, v0, horiz, shooterVel, null, 120).py;
        const ascending = yHi >= yLo;
        for (let b = 0; b < 9; b++) {
            const mid = (lo + hi) * 0.5;
            const sim = simulateArrowFlight(shooterEye, yaw, mid, v0, horiz, shooterVel, null, 120);
            bestTicks = sim.tick;
            const diff = aimPos.y - sim.py;
            if (Math.abs(diff) < 0.03) {
                bestPitch = mid;
                break;
            }
            if (ascending ? diff > 0 : diff < 0) lo = mid;
            else hi = mid;
            bestPitch = mid;
        }
        pitch = bestPitch;
        flightTicks = bestTicks;

        if (mob && predictor) {
            aimPos = predictor.predictPosition(mob, flightTicks, bot, cal);
        }
    }

    const finalHoriz = Math.max(0.25, Math.hypot(aimPos.x - shooterEye.x, aimPos.z - shooterEye.z));
    pitch = Math.max(-1.52, Math.min(1.52, pitch + (cal.gravityBias || 0)));
    const check = simulateArrowFlight(shooterEye, yaw, pitch, v0, finalHoriz, shooterVel, bot, Math.min(120, Math.ceil(flightTicks) + 2));
    ceilingBlocked = Boolean(check.ceilingBlocked && check.tick < Math.max(1, flightTicks - 1));

    return {
        yaw,
        pitch,
        flightTicks,
        aimPos,
        v0,
        ceilingBlocked,
    };
}

/**
 * Неблокирующий трекер выстрела для самообучения калибровки лука в GlobalBrain.
 */
export function trackArrowAndCalibrate(bot, mob, shotInfo, agentOrBrain = null) {
    if (!bot || !mob?.position || !shotInfo) return;
    const brain = agentOrBrain?.recordBowShotOutcome ? agentOrBrain : getGlobalBrain(agentOrBrain || bot);
    if (!brain?.recordBowShotOutcome) return;

    const predictor = getBowPredictor(bot);
    const kin = predictor.getKinematics(mob);
    const initialHurtAt = Number(mob._lastHurtAt || 0);
    const snapshotPos = mob.position.clone ? mob.position.clone() : { x: mob.position.x, y: mob.position.y, z: mob.position.z };
    const impactDelayMs = Math.max(100, Math.min(2200, Math.round(shotInfo.flightTicks * 50)));
    const checkDelayMs = Math.max(150, Math.min(2400, impactDelayMs + 150));

    let gotHit = false;
    let impactMobPos = null;
    const onHurt = (ent) => {
        if (ent && ent.id === mob.id) gotHit = true;
    };
    bot.on?.('entityHurt', onHurt);

    const snapTimer = setTimeout(() => {
        if (mob.position && mob.isValid !== false) {
            impactMobPos = mob.position.clone ? mob.position.clone() : { x: mob.position.x, y: mob.position.y, z: mob.position.z };
        }
    }, impactDelayMs);
    snapTimer.unref?.();

    const timer = setTimeout(() => {
        bot.off?.('entityHurt', onHurt);
        bot.removeListener?.('entityHurt', onHurt);
        if (gotHit || (mob._lastHurtAt && mob._lastHurtAt > initialHurtAt)) {
            brain.recordBowShotOutcome(mob, { hit: true });
            return;
        }
        if (mob.isValid === false) return;
        const mobPos = impactMobPos || mob.position;
        if (!mobPos) return;
        if (Math.hypot(mobPos.x - snapshotPos.x, mobPos.y - snapshotPos.y, mobPos.z - snapshotPos.z) > 10) return; // телепорт
        const aimPos = shotInfo.aimPos;
        const speed = Math.max(0.01, kin.speed);
        const dirX = kin.vx / speed;
        const dirZ = kin.vz / speed;
        const alongTrackError = (mobPos.x - aimPos.x) * dirX + (mobPos.z - aimPos.z) * dirZ;
        const verticalError = (mobPos.y + (mob.height || 1.8) * 0.62) - aimPos.y;
        if (Math.hypot(mobPos.x - aimPos.x, mobPos.z - aimPos.z) > 0.35) {
            brain.recordBowShotOutcome(mob, { hit: false, alongTrackError, verticalError });
        }
    }, checkDelayMs);
    timer.unref?.();
}
