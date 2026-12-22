// Живой тиммейт (Companion AI):
// - невербальный Raycast взгляда игрока («сюда», «этот сундук», «сломай это», «убей этого»)
// - уход с линии прицела хозяина (Line-of-Fire Avoidance)
// - ответное двойное приседание (Shift-Shift)
// - голосовой радар («Осторожно, сзади крипер!», износ инструмента, ночь вдали от дома)
// - ненавязчивая инициатива (Utility AI с отучением одной фразой «не надо»)

import Vec3 from 'vec3';
import { getWorldSleepLightState, extractOfferFromCompanionText, recordCompanionChatTurn } from './groq_chat.js';
import { chooseSafeCombatDir, safeCombatMove, isCreeperIgnited } from './combat_engine.js';
import { findBestInventoryItem, matchesFamily } from './mc_ru_dict.js';
import { isStorageBlock } from './world_memory.js';
import { getGlobalBrain } from './global_brain.js';
import { getDecisionLogger } from './telemetry.js';
import { getPlayerRole, ROLES } from './access_control.js';

function isAirOrFluid(blk) {
    if (!blk?.name) return true;
    return blk.name === 'air' || blk.name === 'cave_air' || blk.name === 'void_air' ||
        blk.name === 'water' || blk.name === 'flowing_water' ||
        blk.name === 'lava' || blk.name === 'flowing_lava';
}

const PASS_THROUGH_PLANTS = new Set([
    'short_grass', 'grass', 'tall_grass', 'fern', 'large_fern', 'dead_bush',
    'vine', 'glow_lichen', 'dandelion', 'poppy', 'blue_orchid', 'allium',
    'azure_bluet', 'red_tulip', 'orange_tulip', 'white_tulip', 'pink_tulip',
    'oxeye_daisy', 'cornflower', 'lily_of_the_valley', 'sunflower', 'lilac',
    'rose_bush', 'peony', 'pink_petals', 'wildflowers', 'bush', 'leaf_litter',
    'sugar_cane', 'snow', 'moss_carpet', 'sweet_berry_bush', 'seagrass', 'tall_seagrass',
]);

function isPassThroughFoliage(name) {
    if (!name) return false;
    return PASS_THROUGH_PLANTS.has(name) || name.endsWith('_tulip') || name.endsWith('_carpet');
}

function isLogOrStem(name) {
    if (!name) return false;
    return name.endsWith('_log') || name.endsWith('_stem') || name.endsWith('_wood');
}

function getLookVector(entity) {
    const yaw = Number(entity?.yaw ?? 0);
    const pitch = Number(entity?.pitch ?? 0);
    const cosPitch = Math.cos(pitch);
    return {
        dx: -Math.sin(yaw) * cosPitch,
        dy: Math.sin(pitch),
        dz: -Math.cos(yaw) * cosPitch,
    };
}

/**
 * По запросу находит сущность или блок под взглядом игрока (Raycast до 24 бл.,
 * пропускает траву/цветы и дотягивается сквозь листву до ствола дерева).
 */
export function resolvePlayerGazeTarget(bot, playerName, maxDist = 24, opts = {}) {
    if (!bot || !playerName) return null;
    const player = bot.players?.[playerName]?.entity;
    if (!player?.position) return null;

    const ignoreFoliage = opts.ignoreFoliage !== false;
    const eyeH = player.eyeHeight ?? 1.62;
    const ex = player.position.x;
    const ey = player.position.y + eyeH;
    const ez = player.position.z;
    const { dx, dy, dz } = getLookVector(player);

    const probe = new Vec3(0, 0, 0);
    const step = 0.25;
    let firstLeavesHit = null;
    let scanLimit = maxDist;

    for (let t = 0.5; t <= scanLimit; t += step) {
        const px = ex + dx * t;
        const py = ey + dy * t;
        const pz = ez + dz * t;

        if (!firstLeavesHit && bot.entities) {
            for (const id in bot.entities) {
                const e = bot.entities[id];
                if (!e || !e.position || e.id === player.id || e.id === bot.entity?.id) continue;
                if (e.isValid === false || e.name === 'item') continue;
                const h = (e.height || 1.8) * 0.5;
                const dEnt = Math.hypot(e.position.x - px, (e.position.y + h) - py, e.position.z - pz);
                const dBase = Math.hypot(e.position.x - px, e.position.y - py, e.position.z - pz);
                if (Math.min(dEnt, dBase) <= 0.95) {
                    return {
                        kind: 'entity',
                        entity: e,
                        pos: new Vec3(e.position.x, e.position.y, e.position.z),
                        dist: t,
                    };
                }
            }
        }

        if (typeof bot.blockAt === 'function') {
            probe.x = Math.floor(px);
            probe.y = Math.floor(py);
            probe.z = Math.floor(pz);
            const blk = bot.blockAt(probe);
            if (!isAirOrFluid(blk)) {
                if (ignoreFoliage && isPassThroughFoliage(blk.name)) {
                    continue;
                }
                const bPos = blk.position
                    ? new Vec3(Math.floor(blk.position.x), Math.floor(blk.position.y), Math.floor(blk.position.z))
                    : new Vec3(probe.x, probe.y, probe.z);
                if (ignoreFoliage && blk.name?.endsWith('_leaves')) {
                    if (!firstLeavesHit) {
                        firstLeavesHit = { kind: 'block', block: blk, pos: bPos, dist: t };
                        scanLimit = Math.min(maxDist, t + 3.5);
                    }
                    continue;
                }
                if (firstLeavesHit) {
                    if (isLogOrStem(blk.name)) {
                        return { kind: 'block', block: blk, pos: bPos, dist: t };
                    }
                    return firstLeavesHit;
                }
                return {
                    kind: isStorageBlock(blk) ? 'chest' : 'block',
                    block: blk,
                    pos: bPos,
                    dist: t,
                };
            }
        }
    }
    return firstLeavesHit || null;
}

/**
 * Единый арбитр занятости бота: запрещает фоновым помощникам (Utility AI, триггерам,
 * Line-of-Fire, Shift-Shift) вмешиваться во время боя, открытого сундука или конечной задачи.
 */
export function isBotBusyForBackgroundAction(agentOrBot, opts = {}) {
    if (!agentOrBot) return true;
    const agent = agentOrBot?.bot ? agentOrBot : (agentOrBot?._horizonAgent || null);
    const bot = agentOrBot?.bot || agentOrBot;
    if (!bot) return true;
    if (bot._horizonCombatBusy || bot._horizonAuraBusy) return true;
    if (bot.vehicle) return true;
    if (bot.currentWindow || bot.targetDigBlock || bot.usingHeldItem || bot.isUsingHeldItem) return true;
    if (agent?._horizonBgMutex || bot?._horizonBgMutex) return true;

    const taskState = agent?._horizonTaskState || bot?._horizonTaskState || null;
    if (taskState?.activeFiniteTask || taskState?.activeFiniteLabel || bot._horizonMiningProgress) {
        return true;
    }
    if (opts.allowStanding === false && taskState?.standingTask) {
        return true;
    }
    return false;
}

/**
 * Уход с линии взгляда/копки игрока (Line-of-Fire Avoidance), чтобы не закрывать обзор и не получать случайные удары.
 */
export async function avoidPlayerLineOfFire(bot, playerName, setCtrl, now = Date.now()) {
    if (!bot?.entity?.position || !playerName) return false;
    if (isBotBusyForBackgroundAction(bot, { allowStanding: true })) return false;
    if (now - (bot._lastLineOfFireCheckAt ?? -Infinity) < 400) return false;
    bot._lastLineOfFireCheckAt = now;

    const player = bot.players?.[playerName]?.entity;
    if (!player?.position) return false;

    const dx = bot.entity.position.x - player.position.x;
    const dz = bot.entity.position.z - player.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist > 1.85 || dist < 0.05) return false;

    const yaw = Number(player.yaw ?? 0);
    const lx = -Math.sin(yaw);
    const lz = -Math.cos(yaw);
    const dot = lx * (dx / dist) + lz * (dz / dist);
    if (dot <= 0.86) return false;

    const ctrl = setCtrl || ((b, k, v) => b.setControlState?.(k, v));
    for (const [sx, sz] of [[-lz, lx], [lz, -lx]]) {
        const dir = chooseSafeCombatDir(bot, sx, sz);
        if (dir) {
            await safeCombatMove(bot, dir, 220, ctrl);
            try { await bot.lookAt?.(player.position.offset(0, player.eyeHeight ?? 1.62, 0), false); } catch { /* ignore */ }
            return true;
        }
    }
    return false;
}

export function isPlayerSneaking(ent) {
    if (!ent) return false;
    return Boolean(
        (((ent.metadata?.[0] ?? 0) & 0x02) !== 0) ||
        ent.isSneaking ||
        ent.crouching ||
        ent.pose === 'crouching'
    );
}

function isEntitySneakingNow(ent) {
    return isPlayerSneaking(ent);
}

/** Проверяет прямую видимость между двумя точками (без твёрдых блоков на пути). */
export function hasClearSightBetween(bot, fromPos, toPos) {
    if (typeof bot?.blockAt !== 'function' || !fromPos || !toPos) return true;
    const dx = toPos.x - fromPos.x;
    const dy = toPos.y - fromPos.y;
    const dz = toPos.z - fromPos.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.6) return true;
    const steps = Math.min(200, Math.ceil(dist / 0.45));
    const probe = new Vec3(0, 0, 0);
    for (let i = 1; i < steps; i++) {
        const t = i / steps;
        probe.x = Math.floor(fromPos.x + dx * t);
        probe.y = Math.floor(fromPos.y + dy * t);
        probe.z = Math.floor(fromPos.z + dz * t);
        try {
            const blk = bot.blockAt(probe);
            if (blk && blk.boundingBox === 'block' && !isPassThroughFoliage(blk.name)) {
                return false;
            }
        } catch {
            return true;
        }
    }
    return true;
}

/** Проверяет, смотрит ли игрок прямо на бота (dot >= 0.86 и чистая линия взгляда). */
export function isPlayerLookingAtBot(playerEnt, botPos, minDot = 0.86, bot = null) {
    if (!playerEnt?.position || !botPos || playerEnt.yaw == null) return false;
    const { dx, dy, dz } = getLookVector(playerEnt);
    const eyeY = playerEnt.position.y + (playerEnt.eyeHeight ?? 1.62);
    const tx = botPos.x - playerEnt.position.x;
    const ty = (botPos.y + 0.9) - eyeY;
    const tz = botPos.z - playerEnt.position.z;
    const dist = Math.hypot(tx, ty, tz);
    if (dist < 0.1) return true;
    const dot = (dx * tx + dy * ty + dz * tz) / dist;
    if (dot < minDot) return false;
    if (bot) {
        return hasClearSightBetween(
            bot,
            new Vec3(playerEnt.position.x, eyeY, playerEnt.position.z),
            new Vec3(botPos.x, botPos.y + 1.2, botPos.z)
        );
    }
    return true;
}

function getOrCreateCrouchSession(bot) {
    if (!bot._crouchMimicSession) {
        bot._crouchMimicSession = {
            state: 'IDLE', // IDLE | RECORDING | REPLAYING | COOLDOWN
            lockedPlayer: null,
            intervals: [],
            currentDownAt: null,
            lastUpAt: null,
            pendingGapMs: 0,
            cooldownUntil: 0,
            prevSneaking: new Map(),
        };
    }
    return bot._crouchMimicSession;
}

function resetCrouchSessionToIdle(sess, cooldownMs = 0) {
    sess.state = cooldownMs > 0 ? 'COOLDOWN' : 'IDLE';
    if (cooldownMs <= 0) sess.lockedPlayer = null;
    sess.intervals = [];
    sess.currentDownAt = null;
    sess.lastUpAt = null;
    sess.pendingGapMs = 0;
    sess.cooldownUntil = cooldownMs > 0 ? Date.now() + cooldownMs : 0;
}

/** Воспроизводит записанную серию приседаний 1-в-1 в глаза lockedPlayer с реалистичной задержкой реакции. */
export async function replayCrouchSequence(agent, intervals, targetUsername, opts = {}) {
    const bot = agent?.bot;
    if (!agent || !bot || !Array.isArray(intervals) || intervals.length === 0) return false;
    const sess = getOrCreateCrouchSession(bot);
    sess.state = 'REACTION_DELAY';
    const ctrl = opts.setCtrl || ((b, k, v) => b.setControlState?.(k, v));
    const sleep = (ms) => new Promise(r => {
        const t = setTimeout(r, Math.max(1, ms));
        t.unref?.();
    });
    const scale = opts.timeScale ?? 1;

    bot._horizonAllowSneak = true;
    try {
        // Поворот головы игроку в глаза + живая пауза: 75% (450..900 мс), 25% (1100..1800 мс)
        const ent0 = bot.players?.[targetUsername]?.entity;
        if (ent0?.position) {
            try { bot.lookAt?.(ent0.position.offset(0, ent0.eyeHeight ?? 1.62, 0), false)?.catch?.(() => {}); } catch { /* ignore */ }
        }
        const reactionDelayMs = opts.reactionDelayMs != null
            ? Number(opts.reactionDelayMs)
            : (Math.random() < 0.75
                ? (450 + Math.floor(Math.random() * 450))
                : (1100 + Math.floor(Math.random() * 700)));
        if (reactionDelayMs > 0) {
            await sleep(Math.round(reactionDelayMs * scale));
        }
        if (bot.interrupt_code || bot._horizonCombatBusy || agent._horizonTaskState?.activeFiniteTask) return false;

        sess.state = 'REPLAYING';
        for (const step of intervals) {
            if (bot.interrupt_code || bot._horizonCombatBusy || agent._horizonTaskState?.activeFiniteTask) break;
            if (step.gapMs > 0) {
                await sleep(Math.round(step.gapMs * scale));
            }
            if (bot.interrupt_code || bot._horizonCombatBusy || agent._horizonTaskState?.activeFiniteTask) break;
            const ent = bot.players?.[targetUsername]?.entity;
            if (ent?.position) {
                try { bot.lookAt?.(ent.position.offset(0, ent.eyeHeight ?? 1.62, 0), false)?.catch?.(() => {}); } catch { /* ignore */ }
            }
            ctrl(bot, 'sneak', true);
            await sleep(Math.round(step.holdMs * scale));
            ctrl(bot, 'sneak', false);
        }
        return true;
    } finally {
        ctrl(bot, 'sneak', false);
        bot._horizonAllowSneak = false;
        resetCrouchSessionToIdle(sess, opts.cooldownMs ?? 1200);
    }
}

/**
 * Зеркальное повторение приседаний 1-в-1 (Mirror Crouch Mimic) с локом на первого игрока.
 */
export async function tickMirrorCrouchMimic(agent, now = Date.now(), opts = {}) {
    const bot = agent?.bot;
    if (!agent || !bot?.entity?.position || !bot.players) return null;
    const sess = getOrCreateCrouchSession(bot);

    if (sess.state === 'REPLAYING' || sess.state === 'REACTION_DELAY') {
        return { state: sess.state, lockedPlayer: sess.lockedPlayer };
    }
    if (sess.state === 'COOLDOWN') {
        if (now < (sess.cooldownUntil || 0)) {
            return { state: 'COOLDOWN', lockedPlayer: sess.lockedPlayer };
        }
        sess.state = 'IDLE';
        sess.lockedPlayer = null;
    }

    if (isBotBusyForBackgroundAction(agent, { allowStanding: true })) {
        if (sess.state === 'RECORDING') resetCrouchSessionToIdle(sess, 0);
        return null;
    }

    const minDot = opts.minDot ?? 0.86;

    if (sess.state === 'RECORDING') {
        const uname = sess.lockedPlayer;
        const ent = uname ? bot.players?.[uname]?.entity : null;
        if (!ent?.position || bot.entity.position.distanceTo(ent.position) > 6.5) {
            resetCrouchSessionToIdle(sess, 0);
            return { state: 'IDLE', cancelled: 'lost_player' };
        }
        const sneakingNow = isPlayerSneaking(ent);
        sess.prevSneaking.set(uname, sneakingNow);

        if (sneakingNow) {
            if (!isPlayerLookingAtBot(ent, bot.entity.position, minDot, bot)) {
                resetCrouchSessionToIdle(sess, 0);
                return { state: 'IDLE', cancelled: 'looked_away' };
            }
            if (sess.currentDownAt == null) {
                sess.pendingGapMs = sess.lastUpAt != null ? Math.max(50, Math.min(650, now - sess.lastUpAt)) : 0;
                sess.currentDownAt = now;
            } else if (now - sess.currentDownAt > 1500) {
                // Игрок сидит на шифте > 1.5с без вставания — обычный крадущийся режим, сбрасываем
                resetCrouchSessionToIdle(sess, 0);
                return { state: 'IDLE', cancelled: 'long_sneak' };
            }
            return { state: 'RECORDING', lockedPlayer: uname, count: sess.intervals.length };
        }

        // !sneakingNow
        if (sess.currentDownAt != null) {
            const holdMs = Math.max(60, Math.min(1200, now - sess.currentDownAt));
            if (sess.intervals.length < 12) {
                sess.intervals.push({ holdMs, gapMs: sess.intervals.length === 0 ? 0 : (sess.pendingGapMs || 80) });
            }
            sess.currentDownAt = null;
            sess.lastUpAt = now;
        }

        const silenceMs = sess.lastUpAt != null ? (now - sess.lastUpAt) : 0;
        if (sess.intervals.length > 0 && (silenceMs >= 650 || sess.intervals.length >= 12)) {
            const seq = [...sess.intervals];
            if (opts.syncReplay) {
                await replayCrouchSequence(agent, seq, uname, opts);
                return { state: 'REPLAYED', lockedPlayer: uname, replayed: seq };
            }
            replayCrouchSequence(agent, seq, uname, opts).catch(() => {});
            return { state: 'REPLAYING', lockedPlayer: uname, replayed: seq };
        }
        return { state: 'RECORDING', lockedPlayer: uname, count: sess.intervals.length };
    }

    // IDLE: ищем первого игрока с переходом стоял -> присел с взглядом на бота
    for (const uname in bot.players) {
        if (!uname || uname === bot.username) continue;
        const ent = bot.players[uname]?.entity;
        if (!ent?.position) continue;
        const dist = bot.entity.position.distanceTo(ent.position);
        const sneakingNow = isPlayerSneaking(ent);
        const prev = Boolean(sess.prevSneaking.get(uname));
        sess.prevSneaking.set(uname, sneakingNow);
        if (sess.prevSneaking.size > 32) {
            for (const k of sess.prevSneaking.keys()) {
                if (!bot.players[k]) sess.prevSneaking.delete(k);
            }
        }
        if (dist > 6.5) continue;
        if (getPlayerRole(agent, uname) === ROLES.GUEST) continue;
        if (!prev && sneakingNow && isPlayerLookingAtBot(ent, bot.entity.position, minDot, bot)) {
            sess.state = 'RECORDING';
            sess.lockedPlayer = uname;
            sess.intervals = [];
            sess.currentDownAt = now;
            sess.lastUpAt = null;
            sess.pendingGapMs = 0;
            return { state: 'RECORDING', lockedPlayer: uname, count: 0 };
        }
    }

    return { state: 'IDLE', lockedPlayer: null };
}

/**
 * Отслеживает двойное приседание (Shift-Shift) ближайшего игрока и дружелюбно отвечает приседанием раз в 15 с.
 */
export async function checkAndRespondShiftShift(bot, setCtrl = null, now = Date.now(), opts = {}) {
    if (!bot?.entity?.position || !bot.players) return false;
    if (isBotBusyForBackgroundAction(bot, { allowStanding: true })) return false;
    if (now - (bot._lastShiftReplyAt ?? -Infinity) < 15_000) return false;

    if (!bot._horizonShiftPulses) bot._horizonShiftPulses = new Map();
    const ctrl = setCtrl || ((b, k, v) => b.setControlState?.(k, v));

    let triggeredPlayer = null;
    for (const uname in bot.players) {
        if (!uname || uname === bot.username) continue;
        const ent = bot.players[uname]?.entity;
        if (!ent?.position) continue;
        if (bot.entity.position.distanceTo(ent.position) > 4.5) continue;

        let state = bot._horizonShiftPulses.get(uname);
        if (!state) {
            state = { prevSneak: false, pulses: [] };
            bot._horizonShiftPulses.set(uname, state);
            if (bot._horizonShiftPulses.size > 32) {
                for (const k of bot._horizonShiftPulses.keys()) {
                    if (!bot.players[k]) bot._horizonShiftPulses.delete(k);
                }
            }
        }

        const sneakingNow = isEntitySneakingNow(ent);
        if (sneakingNow && !state.prevSneak) {
            state.pulses.push(now);
        }
        state.prevSneak = sneakingNow;

        // Также проверяем недавние сэмплы в трекере, если они записывались внешними тестами
        const trackerEntry = bot._horizonMotionTracker?.get?.(uname);
        if (trackerEntry?.breadcrumbs?.length >= 2) {
            const recent = trackerEntry.breadcrumbs.filter(b => now - b.ts <= 1500);
            let trackerPulses = 0;
            let prev = false;
            for (const b of recent) {
                if (b.sneaking && !prev) trackerPulses++;
                prev = Boolean(b.sneaking);
            }
            if (trackerPulses >= 2 && state.pulses.length < 2) {
                state.pulses = [now - 300, now];
            }
        }

        while (state.pulses.length > 0 && now - state.pulses[0] > 1500) {
            state.pulses.shift();
        }
        if (state.pulses.length >= 2) {
            triggeredPlayer = uname;
            state.pulses = [];
            break;
        }
    }

    if (!triggeredPlayer) return false;
    if (bot._horizonBgMutex || bot._horizonAgent?._horizonBgMutex) return false;
    bot._lastShiftReplyAt = now;
    bot._horizonAllowSneak = true;
    bot._horizonBgMutex = true;
    const stepMs = opts.stepMs ?? 70;
    try {
        ctrl(bot, 'sneak', true);
        await new Promise(r => setTimeout(r, stepMs));
        ctrl(bot, 'sneak', false);
        await new Promise(r => setTimeout(r, stepMs));
        ctrl(bot, 'sneak', true);
        await new Promise(r => setTimeout(r, stepMs));
    } finally {
        ctrl(bot, 'sneak', false);
        bot._horizonAllowSneak = false;
        bot._horizonBgMutex = false;
    }
    return { responded: true, playerName: triggeredPlayer };
}

/**
 * Голосовой радар («Шестое чувство»): крипер сзади хозяина, критический износ инструмента, ночь вдали от дома.
 */
export function tickSixthSenseRadar(agent, now = Date.now()) {
    const bot = agent?.bot;
    if (!bot?.entity?.position) return [];
    if (!agent._horizonRadarCooldowns) agent._horizonRadarCooldowns = {};
    const cds = agent._horizonRadarCooldowns;
    const alerts = [];
    const COOLDOWN_MS = 90_000;

    // 1. Крипер за спиной хозяина/ближайшего игрока
    if (now - (cds.creeper_behind ?? -Infinity) >= COOLDOWN_MS && bot.entities && bot.players) {
        const ownerName = agent._horizonOwner || agent._horizonLastSender || null;
        let watchEnt = ownerName ? bot.players[ownerName]?.entity : null;
        if (!watchEnt) {
            for (const uname in bot.players) {
                if (uname !== bot.username && bot.players[uname]?.entity?.position) {
                    watchEnt = bot.players[uname].entity;
                    break;
                }
            }
        }
        if (watchEnt?.position) {
            const yaw = Number(watchEnt.yaw ?? 0);
            const lx = -Math.sin(yaw);
            const lz = -Math.cos(yaw);
            for (const id in bot.entities) {
                const e = bot.entities[id];
                if (!e || e.name !== 'creeper' || !e.position || e.isValid === false) continue;
                const dx = e.position.x - watchEnt.position.x;
                const dz = e.position.z - watchEnt.position.z;
                const dist = Math.hypot(dx, dz);
                if (dist > 0.2 && dist <= 7.5) {
                    const dot = lx * (dx / dist) + lz * (dz / dist);
                    if (dot < -0.15 || (isCreeperIgnited(e) && dist <= 6.0)) {
                        cds.creeper_behind = now;
                        agent.openChat?.('Осторожно, сзади крипер!');
                        alerts.push('creeper_behind');
                        break;
                    }
                }
            }
        }
    }

    // 2. Критический износ активного инструмента/оружия (<= 12 ударов)
    if (now - (cds.low_durability ?? -Infinity) >= COOLDOWN_MS) {
        const held = bot.heldItem;
        const maxD = held?.maxDurability ?? bot.registry?.itemsByName?.[held?.name]?.maxDurability ?? 0;
        if (maxD > 0 && held.durabilityUsed != null) {
            const rem = maxD - held.durabilityUsed;
            if (rem > 0 && rem <= 12) {
                cds.low_durability = now;
                agent.openChat?.(`Внимание: ${held.name} почти сломан (осталось ${rem} ед. прочности)!`);
                alerts.push('low_durability');
            }
        }
    }

    // 3. Наступление ночи вдали от дома (> 120 бл.)
    if (now - (cds.night_far_home ?? -Infinity) >= COOLDOWN_MS) {
        const tod = Number(bot.time?.timeOfDay ?? 0);
        const home = agent.memory_bank?.recallPlace?.('дом');
        if (tod >= 12540 && tod <= 23000 && Array.isArray(home)) {
            const distHome = Math.hypot(bot.entity.position.x - home[0], bot.entity.position.z - home[2]);
            if (distHome > 120) {
                cds.night_far_home = now;
                agent.openChat?.(`Темнеет, а мы далеко от дома (${Math.round(distHome)} бл.).`);
                alerts.push('night_far_home');
            }
        }
    }

    return alerts;
}

const UTILITY_SCRATCH_POS = new Vec3(0, 0, 0);

/**
 * Ненавязчивая инициатива (Utility AI) в простое рядом с хозяином (порог >= 0.75, отучается фразой «не надо»).
 */
export async function tickCompanionUtilityAI(agent, now = Date.now(), opts = {}) {
    const bot = agent?.bot;
    if (!agent || !bot?.entity?.position || agent._horizonUtilityDisabled) return null;
    if (isBotBusyForBackgroundAction(agent)) return null;
    if (!opts.force && now - (agent._lastUtilityCheckAt ?? -Infinity) < 3000) return null;
    agent._lastUtilityCheckAt = now;

    const ownerName = agent._horizonOwner || agent._horizonLastSender || null;
    let playerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;
    let targetName = ownerName;
    if (!playerEnt) {
        for (const uname in (bot.players || {})) {
            if (uname !== bot.username && bot.players[uname]?.entity?.position) {
                playerEnt = bot.players[uname].entity;
                targetName = uname;
                break;
            }
        }
    }
    if (!playerEnt?.position || bot.entity.position.distanceTo(playerEnt.position) > 6.5) return null;

    const brain = getGlobalBrain(agent);
    const logger = getDecisionLogger(agent);
    const items = bot.inventory?.items?.() || [];

    // Zero-alloc проход по инвентарю (еда + факел за один цикл)
    let totalFood = 0;
    let firstFood = null;
    let torchItem = null;
    for (let i = 0; i < items.length; i++) {
        const it = items[i];
        if (!it?.name) continue;
        if (!torchItem && it.name === 'torch') torchItem = it;
        if (matchesFamily('food', it.name)) {
            totalFood += Number(it.count) || 0;
            if (!firstFood) firstFood = it;
        }
    }

    // 1. Поделиться едой с раненым хозяином
    const playerHp = playerEnt.health ?? bot._horizonPlayerHealth?.get?.(targetName) ?? 20;
    const shareUtility = (playerHp <= 12 && totalFood >= 6 ? 0.95 : 0) * brain.getUtilityWeight('share_food');

    // 2. Осветить рабочее место хозяина в темноте
    const playerCellBlk = typeof bot.blockAt === 'function' ? bot.blockAt(playerEnt.position) : null;
    const tod = Number(bot.time?.timeOfDay ?? 0);
    const isDark = (playerCellBlk?.light != null && playerCellBlk.light < 7) || (tod >= 12540 && tod <= 23000);
    if (playerEnt.position) {
        const lastStand = agent._utilityPlayerStill;
        const moved = !lastStand || Math.hypot(playerEnt.position.x - lastStand.x, playerEnt.position.z - lastStand.z) > 0.9;
        agent._utilityPlayerStill = moved
            ? { x: playerEnt.position.x, z: playerEnt.position.z, since: now }
            : lastStand;
    }
    const stoodLongInDark = isDark && agent._utilityPlayerStill && (now - agent._utilityPlayerStill.since >= 6000);
    const lightUtility = (stoodLongInDark && torchItem ? 0.85 : 0) * brain.getUtilityWeight('light_workplace');

    if (shareUtility >= 0.75 && shareUtility >= lightUtility && now - (agent._lastShareFoodAt ?? -Infinity) >= 25_000) {
        agent._lastShareFoodAt = now;
        const bestFood = findBestInventoryItem(bot, 'food') || firstFood;
        if (bestFood && typeof bot.toss === 'function') {
            agent._horizonBgMutex = true;
            try {
                await bot.lookAt?.(playerEnt.position.offset(0, 1.5, 0), true);
                await bot.toss(bestFood.type ?? bestFood.name, null, Math.min(2, bestFood.count));
                agent._lastUtilityAction = { key: 'share_food', at: now };
                agent.openChat?.('Держи перекус, подлечись!');
                logger.thought('utility_share_food', { targetName, playerHp, score: shareUtility });
                return { action: 'share_food', score: shareUtility };
            } catch {
                // ignore toss error
            } finally {
                agent._horizonBgMutex = false;
            }
        }
    }

    if (lightUtility >= 0.75 && torchItem && typeof bot.placeBlock === 'function' && now - (agent._lastLightWorkAt ?? -Infinity) >= 25_000) {
        UTILITY_SCRATCH_POS.x = Math.floor(bot.entity.position.x);
        UTILITY_SCRATCH_POS.y = Math.floor(bot.entity.position.y) - 1;
        UTILITY_SCRATCH_POS.z = Math.floor(bot.entity.position.z);
        const floor = bot.blockAt?.(UTILITY_SCRATCH_POS);
        UTILITY_SCRATCH_POS.y += 1;
        const feet = bot.blockAt?.(UTILITY_SCRATCH_POS);
        if (floor && !isAirOrFluid(floor) && isAirOrFluid(feet)) {
            agent._lastLightWorkAt = now;
            agent._horizonBgMutex = true;
            try {
                await bot.equip?.(torchItem, 'hand');
                await bot.placeBlock(floor, new Vec3(0, 1, 0));
                agent._lastUtilityAction = { key: 'light_workplace', at: now };
                agent.openChat?.('Ставлю факел, чтобы было светлее.');
                logger.thought('utility_light_workplace', { targetName, score: lightUtility });
                return { action: 'light_workplace', score: lightUtility };
            } catch {
                // ignore torch place error
            } finally {
                agent._horizonBgMutex = false;
            }
        }
    }

    return null;
}

/** Проверяет, что клетка (cx, fy, cz) — безопасный твёрдый пол без ям в радиусе 1.6 бл. */
function isSafeStandCell(bot, cx, fy, cz) {
    const floor = bot.blockAt(new Vec3(cx, fy - 1, cz));
    const feet = bot.blockAt(new Vec3(cx, fy, cz));
    const head = bot.blockAt(new Vec3(cx, fy + 1, cz));
    if (!floor || floor.boundingBox !== 'block') return false;
    if (/leaves|fence|wall|water|lava|slab|stairs|snow/.test(floor.name || '')) return false;
    if (feet && feet.boundingBox === 'block') return false;
    if (head && head.boundingBox === 'block') return false;
    if (feet && /fence|wall|gate|leaves|water|lava|cactus|berry/.test(feet.name || '')) return false;
    return true;
}

/**
 * Защита от падения в ямы при Sneak-Orbit:
 * вычисляет вектор бокового шага из bot.entity.yaw, проверяет дистанции 0.6, 1.2, 1.9 + ширину 0.45
 * и отсутствие ЛЮБОЙ ямы глубиной >= 1 бл. в радиусе 1.6 бл. от точки шага.
 */
export function isFlatSideStep(bot, ownerPos, key) {
    if (typeof bot.blockAt !== 'function') return true;
    const p = bot.entity.position;
    let vx;
    let vz;
    if (typeof bot.entity.yaw === 'number') {
        const yaw = bot.entity.yaw;
        vx = key === 'left' ? -Math.cos(yaw) : Math.cos(yaw);
        vz = key === 'left' ? Math.sin(yaw) : -Math.sin(yaw);
    } else {
        const rx = p.x - ownerPos.x;
        const rz = p.z - ownerPos.z;
        const d = Math.max(0.5, Math.hypot(rx, rz));
        const s = key === 'right' ? 1 : -1;
        vx = (-rz / d) * s;
        vz = (rx / d) * s;
    }
    const fy = Math.floor(p.y);
    const px = -vz;
    const pz = vx;
    try {
        for (const dist of [0.6, 1.2, 1.9]) {
            const bx = p.x + vx * dist;
            const bz = p.z + vz * dist;
            for (const lat of [-0.45, 0, 0.45]) {
                const cx = Math.floor(bx + px * lat);
                const cz = Math.floor(bz + pz * lat);
                if (!isSafeStandCell(bot, cx, fy, cz)) return false;
            }
        }
        // Проверка на любую яму >= 1 бл. в радиусе 1.6 бл. вокруг точки шага (1.2 бл.)
        const midX = Math.floor(p.x + vx * 1.2);
        const midZ = Math.floor(p.z + vz * 1.2);
        for (let dx = -1; dx <= 1; dx++) {
            for (let dz = -1; dz <= 1; dz++) {
                if (Math.hypot(dx, dz) > 1.6) continue;
                const fl = bot.blockAt(new Vec3(midX + dx, fy - 1, midZ + dz));
                if (!fl || fl.boundingBox !== 'block' || /water|lava/.test(fl.name || '')) {
                    return false;
                }
            }
        }
    } catch {
        return false;
    }
    return true;
}

function buildIdleChatterMessage(agent, bot, ownerEnt) {
    const idle = agent._horizonIdleState;
    const heldName = String(ownerEnt?.heldItem?.name || '');
    const st = getWorldSleepLightState(bot);
    const pool = [];

    // Предложения строго по времени суток, погоде и измерению — и только то, что бот реально умеет выполнить!
    if (st.isOverworld && st.isThunder) {
        pool.push(st.hasBedNearby
            ? 'гроза на улице — можно лечь спать прямо сейчас, пойдём спать?)'
            : 'гроза на улице — может поставить кровать и поспать, или построить укрытие?)');
    } else if (st.isOverworld && st.isNight) {
        pool.push(st.hasBedNearby
            ? 'уже ночь на дворе — пойдём спать или осветить тут всё факелами?)'
            : 'уже ночь на дворе — может поставить кровать и поспать, или осветить тут всё факелами?)');
    } else if (st.isOverworld && st.isDusk) {
        pool.push('скоро стемнеет — хочешь, осветить тут всё факелами?)');
    } else if (st.isOverworld && st.isRaining) {
        pool.push('дождик зарядил — может построить укрытие, чтобы переждать?)');
    }

    if (heldName && (heldName.endsWith('_pickaxe') || heldName.endsWith('_axe') || heldName.endsWith('_shovel') ||
        heldName.endsWith('_planks') || heldName.includes('stone') || heldName.includes('dirt'))) {
        pool.push('строишь что-то годное?) если надо дерева нарубить или место расчистить — просто скажи');
    }
    if (st.isOverworld && !st.isNight && !st.isThunder) {
        pool.push('тихо тут и светло — если надо, могу дерева нарубить или мобов погонять)');
        pool.push('как дела вообще? если есть задача — пиши, всё сделаю)');
        pool.push('какие планы? можем пойти добывать ресурсы или построить укрытие)');
    } else if (!st.isOverworld) {
        pool.push('будь начеку в этом измерении — если что, прикрою от мобов)');
    }

    const idx = ((idle.lastChatterIdx ?? -1) + 1) % pool.length;
    idle.lastChatterIdx = idx;
    return pool[idx];
}

const HURT_BY_OWNER_REPLIES = [
    'Эй, хозяин, зачем ты меня бьёшь? Мне же больно!',
    'Ай! За что ты так со мной, хозяин?',
    'Больно вообще-то! Я же тебе помогаю!',
    'Эй, полегче с руками, я не враг!',
    'Ой! Если я что-то не так сделал — просто скажи, не бей!',
    'Хватит драться, хозяин, у меня от этого броня трещит!',
    'Ауч! Прекрати, пожалуйста, это обидно и больно.',
    'Зачем ты меня ударил? Мы же в одной команде!',
    'Больно! Я тебе что, крипер какой-то?',
    'Эй, осторожнее! Ты случайно задел или специально?',
    'Уф, ощутимый удар... Не надо так, хозяин.',
    'Я всё понимаю, но бить напарника — нечестно!',
    'Ай-ай! Пощади, я ещё пригожусь и в шахте, и в бою!',
    'Ну вот, прилетело ни за что... Зачем?',
    'Хозяин, не бей! Скажи лучше, что сделать — я всё выполню.',
    'Больно же! Хочешь проверить прочность моей брони?',
    'Эй, ты чего? Я тут мирно рядом стою, никого не трогаю!',
    'Ой, больно! Сейчас и правда обижусь и уйду в шахту!',
    'Не бей меня, я хороший бот и слушаюсь тебя!',
    'Ай! Руки прочь от напарника, хозяин!',
    'Так себе шутка, хозяин — мне реально больно.',
    'Пожалуйста, не бей, у меня и так сердечки не бесконечные!',
    'Что я не так сделал? Скажи словами, а не кулаками!',
    'Ау! Я же свой, зачем меня колотить?',
    'Хватит меня пинать, давай лучше пойдём добывать ресурсы!',
    'Больно, хозяин! Если мешаю — просто напиши «стой смирно» или «отойди».',
];

/** Выбирает неповторяющуюся реплику при ударе игрока (перебор всех 26 вариантов без повторов подряд). */
export function pickHurtByPlayerReply(agent, attackerName = '') {
    if (!agent._hurtReplyBag || agent._hurtReplyBag.length === 0) {
        const indices = Array.from({ length: HURT_BY_OWNER_REPLIES.length }, (_, i) => i);
        for (let i = indices.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [indices[i], indices[j]] = [indices[j], indices[i]];
        }
        if (agent._lastHurtReplyIdx != null && indices[indices.length - 1] === agent._lastHurtReplyIdx && indices.length > 1) {
            [indices[0], indices[indices.length - 1]] = [indices[indices.length - 1], indices[0]];
        }
        agent._hurtReplyBag = indices;
    }
    const idx = agent._hurtReplyBag.pop();
    agent._lastHurtReplyIdx = idx;
    let line = HURT_BY_OWNER_REPLIES[idx];
    const ownerName = agent._horizonOwner || '';
    if (attackerName && ownerName && attackerName !== ownerName) {
        line = line.replace(/хозяин/giu, attackerName);
    }
    return line;
}

/** Реакция бота на удар от игрока (реплика из 26 фраз + взгляд в глаза обидчику). */
export function reactToPlayerHit(agent, attackerEnt, attackerName = '', now = Date.now()) {
    const bot = agent?.bot;
    if (!agent || !bot) return null;
    if (now - (bot._lastHitComplaintAt ?? -Infinity) < 1800) return null;
    bot._lastHitComplaintAt = now;
    const msg = pickHurtByPlayerReply(agent, attackerName);
    agent.openChat?.(msg);
    if (attackerEnt?.position) {
        try {
            bot.lookAt?.(attackerEnt.position.offset(0, attackerEnt.eyeHeight ?? 1.62, 0), false)?.catch?.(() => {});
        } catch {
            // ignore
        }
    }
    return msg;
}

/** Лёгкое поддержание контакта глазами с хозяином в простое (~раз в 350 мс, без взгляда вниз). */
export function tickIdleEyeContact(agent, now = Date.now()) {
    const bot = agent?.bot;
    if (!agent || !bot?.entity?.position || agent._horizonIdlePersonaDisabled) return false;
    if (bot._horizonCombatBusy || bot._horizonMiningProgress || bot.targetDigBlock || bot.currentWindow) return false;
    if (bot.pathfinder?.isMoving?.()) return false;
    if (isBotBusyForBackgroundAction(agent, { allowStanding: true })) return false;
    if (now - (agent._lastIdleEyeContactAt ?? -Infinity) < 350) return false;
    agent._lastIdleEyeContactAt = now;

    const ownerName = agent._horizonOwner || agent._horizonLastSender || null;
    let ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;
    if (!ownerEnt) {
        for (const uname in (bot.players || {})) {
            if (uname !== bot.username && bot.players[uname]?.entity?.position) {
                ownerEnt = bot.players[uname].entity;
                break;
            }
        }
    }
    if (!ownerEnt?.position) return false;
    if (bot.entity.position.distanceTo(ownerEnt.position) > 5.5) return false;
    try {
        bot.lookAt?.(ownerEnt.position.offset(0, ownerEnt.eyeHeight ?? 1.62, 0), false)?.catch?.(() => {});
        return true;
    } catch {
        return false;
    }
}

/**
 * Живое поведение напарника в простое (взгляд в глаза, приседания, неспешная прогулка по дуге и реплики Хозяину).
 */
export async function tickIdlePlayerPersona(agent, now = Date.now(), opts = {}) {
    const bot = agent?.bot;
    if (!agent || !bot?.entity?.position || agent._horizonIdlePersonaDisabled) return null;
    if (bot._crouchMimicSession?.state === 'RECORDING' || bot._crouchMimicSession?.state === 'REPLAYING' || bot._crouchMimicSession?.state === 'REACTION_DELAY') return null;
    if (isBotBusyForBackgroundAction(agent, { allowStanding: true })) return null;
    if (!opts.force && now - (agent._lastIdlePersonaAt ?? -Infinity) < 650) return null;
    agent._lastIdlePersonaAt = now;

    const ownerName = agent._horizonOwner || agent._horizonLastSender || null;
    let ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;
    if (!ownerEnt) {
        for (const uname in (bot.players || {})) {
            if (uname !== bot.username && bot.players[uname]?.entity?.position) {
                ownerEnt = bot.players[uname].entity;
                break;
            }
        }
    }
    if (!ownerEnt?.position) return null;
    const dist = bot.entity.position.distanceTo(ownerEnt.position);
    if (dist > 5.5) return null;

    if (!agent._horizonIdleState) {
        agent._horizonIdleState = {
            enteredAt: now,
            lastLookAt: -Infinity,
            nextSneakAt: now + 16_000 + Math.floor(Math.random() * 9_000),
            nextWalkAt: now + 9_000 + Math.floor(Math.random() * 5_000),
            nextChatterAt: now + 75_000,
            walkSign: 1,
            lastChatterIdx: -1,
        };
    }
    const idle = agent._horizonIdleState;
    const ctrl = opts.setCtrl || ((b, k, v) => b.setControlState?.(k, v));
    const res = { looked: false, sneaked: false, walked: false, chatted: false, message: null };
    const eyePos = () => ownerEnt.position.offset(0, ownerEnt.eyeHeight ?? 1.62, 0);

    // 1. Постоянный взгляд в глаза хозяину (НИКОГДА не копируем наклон головы вниз)
    if (opts.force || now - idle.lastLookAt >= 350) {
        idle.lastLookAt = now;
        try {
            await bot.lookAt?.(eyePos(), false);
            res.looked = true;
        } catch {
            // ignore look error
        }
    }

    const sleepMs = (ms) => new Promise(r => {
        const t = setTimeout(r, ms);
        t.unref?.();
    });

    // 2. Shift-Shift-Shift: серия из 3-4 быстрых тапов (110 мс вкл / 90 мс выкл) раз в 16-25с
    if ((opts.forceSneak || now >= idle.nextSneakAt) && !agent._horizonBgMutex && !bot._horizonBgMutex) {
        idle.nextSneakAt = now + 16_000 + Math.floor(Math.random() * 9_000);
        agent._horizonBgMutex = true;
        bot._horizonBgMutex = true;
        bot._horizonAllowSneak = true;
        const taps = 3 + Math.floor(Math.random() * 2);
        const onMs = opts.sneakMs ?? 110;
        const offMs = opts.sneakMs != null ? opts.sneakMs : 90;
        try {
            for (let i = 0; i < taps && !bot.interrupt_code; i++) {
                ctrl(bot, 'sneak', true);
                try { bot.lookAt?.(eyePos(), false)?.catch?.(() => {}); } catch { /* ignore */ }
                await sleepMs(onMs);
                ctrl(bot, 'sneak', false);
                await sleepMs(offMs);
            }
            res.sneaked = true;
        } finally {
            ctrl(bot, 'sneak', false);
            bot._horizonAllowSneak = false;
            bot._horizonBgMutex = false;
            agent._horizonBgMutex = false;
        }
    }

    // 3. Sneak-Orbit: плавный стрейф left/right лицом к хозяину на шифте (дистанция 2.0-4.0 бл.), БЕЗ прыжков и рывков forward/back
    if ((opts.forceWalk || now >= idle.nextWalkAt) && !isBotBusyForBackgroundAction(agent, { allowStanding: true })) {
        idle.nextWalkAt = now + 9_000 + Math.floor(Math.random() * 5_000);
        const sign = idle.walkSign || 1;
        idle.walkSign = -sign;
        const key = sign > 0 ? 'right' : 'left';
        const orbitMs = opts.walkMs ?? (1500 + Math.floor(Math.random() * 900));
        const useSneak = opts.noSneakOrbit ? false : true;
        agent._horizonBgMutex = true;
        bot._horizonIdleOrbit = true;
        if (useSneak) bot._horizonAllowSneak = true;
        const endAt = Date.now() + orbitMs;
        try {
            if (useSneak) ctrl(bot, 'sneak', true);
            let steps = 0;
            do {
                if (bot.interrupt_code || bot._horizonCombatBusy || bot._horizonAuraBusy || bot.currentWindow || bot.targetDigBlock) break;
                if (agent._horizonTaskState?.activeFiniteTask || agent._horizonTaskState?.activeFiniteLabel) break;
                const p = bot.entity.position;
                const d = Math.hypot(p.x - ownerEnt.position.x, p.z - ownerEnt.position.z);
                if (d < 2.0 || d > 4.0 || !isFlatSideStep(bot, ownerEnt.position, key)) {
                    ctrl(bot, 'left', false);
                    ctrl(bot, 'right', false);
                    break;
                }
                // Неблокирующий поворот взгляда, чтобы не тормозить цикл анимацией
                try { bot.lookAt?.(eyePos(), false)?.catch?.(() => {}); } catch { /* ignore */ }
                ctrl(bot, key, true);
                ctrl(bot, 'jump', false);
                res.walked = true;
                await sleepMs(opts.walkMs != null ? Math.min(opts.walkMs, 10) : 160);
                steps++;
            } while (Date.now() < endAt && steps < 40);
            res.walked = res.walked || steps > 0;
            try { await bot.lookAt?.(eyePos(), false); } catch { /* ignore */ }
        } catch {
            // ignore orbit error
        } finally {
            ctrl(bot, 'left', false);
            ctrl(bot, 'right', false);
            ctrl(bot, 'forward', false);
            ctrl(bot, 'back', false);
            ctrl(bot, 'jump', false);
            if (useSneak) {
                ctrl(bot, 'sneak', false);
                bot._horizonAllowSneak = false;
            }
            bot._horizonIdleOrbit = false;
            agent._horizonBgMutex = false;
        }
    }

    // 4. Ненавязчивые живые реплики при простое >= 180с (кулдаун 3-4.5 мин, чтобы не навязываться)
    const lastCmdAt = agent._horizonLastCommandAt ?? idle.enteredAt;
    if (opts.forceChatter || (now - lastCmdAt >= 180_000 && now >= idle.nextChatterAt)) {
        idle.nextChatterAt = now + 180_000 + Math.floor(Math.random() * 90_000);
        const msg = buildIdleChatterMessage(agent, bot, ownerEnt);
        agent.openChat?.(msg);
        recordCompanionChatTurn(agent, 'assistant', msg);
        const offer = extractOfferFromCompanionText(msg, bot, ownerName);
        if (offer) {
            agent._horizonPendingOffer = offer;
        }
        res.chatted = true;
        res.message = msg;
    }

    return res;
}

// ── 5. Наблюдатель живых действий хозяина (сундуки, долгие драки, получение урона -> интерактивная помощь) ──

export function recordOwnerActivity(bot, kind, detail = '', now = Date.now()) {
    if (!bot) return;
    if (!Array.isArray(bot._horizonOwnerActivityLog)) bot._horizonOwnerActivityLog = [];
    bot._horizonOwnerActivityLog.push({ kind, detail: String(detail || '').slice(0, 40), at: now });
    if (bot._horizonOwnerActivityLog.length > 24) {
        bot._horizonOwnerActivityLog.splice(0, bot._horizonOwnerActivityLog.length - 24);
    }
}

export function formatOwnerActivitySummary(bot, windowMs = 90_000) {
    const log = bot?._horizonOwnerActivityLog;
    if (!Array.isArray(log) || log.length === 0) return '';
    const cutoff = Date.now() - windowMs;
    const recent = log.filter(e => e.at >= cutoff);
    if (recent.length === 0) return '';
    const counts = new Map();
    for (const e of recent) {
        const key = e.detail ? `${e.kind}(${e.detail})` : e.kind;
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    return [...counts.entries()].slice(-4).map(([k, n]) => (n > 1 ? `${k} x${n}` : k)).join(', ').slice(0, 120);
}

/**
 * Анализирует серию действий хозяина в реальном времени и реагирует как живой напарник:
 * - частые открытия сундука (>= 4 за 45с) -> живой вопрос;
 * - долгое избиение одного моба (>= 4 ударов за 20с) -> «а за что ты его убиваешь?)»;
 * - частый урон по хозяину (>= 3 за 25с) -> спрашивает «не нужна ли помощь?» и ставит _horizonPendingHelpOffer.
 */
export function observeOwnerActivityEvent(agent, kind, meta = {}, now = Date.now()) {
    const bot = agent?.bot;
    if (!agent || !bot) return null;
    recordOwnerActivity(bot, kind, meta.detail || meta.mobName || '', now);

    if (!bot._horizonActivityState) {
        bot._horizonActivityState = {
            chestOpens: [],
            mobHits: new Map(),
            ownerHurts: [],
            cooldowns: {},
        };
    }
    const st = bot._horizonActivityState;
    const owner = meta.owner || agent._horizonOwner || Object.keys(bot.players || {}).find(u => u !== bot.username) || 'хозяин';

    if (kind === 'chest_open') {
        st.chestOpens = st.chestOpens.filter(t => now - t < 45_000);
        st.chestOpens.push(now);
        if (st.chestOpens.length >= 4 && now - (st.cooldowns.chest || 0) >= 90_000) {
            st.cooldowns.chest = now;
            st.chestOpens = [];
            const msg = 'а ты чё в сундук уже раз пять заглянул и ничего не положил, потерял что то?)';
            agent.openChat?.(msg);
            return { reaction: 'chest_curiosity', message: msg };
        }
    } else if (kind === 'attack_mob') {
        const key = String(meta.mobId ?? meta.mobName ?? 'mob');
        const arr = (st.mobHits.get(key) || []).filter(t => now - t < 20_000);
        arr.push(now);
        while (!st.mobHits.has(key) && st.mobHits.size >= 16) {
            st.mobHits.delete(st.mobHits.keys().next().value);
        }
        st.mobHits.set(key, arr);
        if (arr.length >= 4 && now - (st.cooldowns.mob || 0) >= 75_000) {
            st.cooldowns.mob = now;
            st.mobHits.delete(key);
            const isPeaceful = /^(?:villager|cow|sheep|pig|chicken|horse|iron_golem|wolf|cat|fox|rabbit)$/.test(String(meta.mobName || ''));
            const msg = isPeaceful
                ? 'ого, а за что ты его убиваешь? он же вроде мирный хд)'
                : 'а за что ты его так долго лупишь? помочь добить?)';
            agent.openChat?.(msg);
            return { reaction: 'mob_curiosity', message: msg };
        }
    } else if (kind === 'owner_hurt') {
        if (agent._horizonOwner && meta.owner && meta.owner !== agent._horizonOwner) return null;
        st.ownerHurts = st.ownerHurts.filter(t => now - t < 25_000);
        st.ownerHurts.push(now);
        const alreadyHelping = Boolean(bot._horizonCombatBusy || String(agent.actions?.currentActionLabel || '').includes('fightMobSmart'));
        if (st.ownerHurts.length >= 3 && !alreadyHelping && now - (st.cooldowns.help || 0) >= 45_000) {
            st.cooldowns.help = now;
            st.ownerHurts = [];
            bot._horizonPendingHelpOffer = { owner, at: now, expiresAt: now + 60_000 };
            const msg = 'вижу тебя там бьют, не нужна ли моя помощь?) напиши «нужна» или «да», я мигом тпнусь в броне и разнесу их!';
            agent.openChat?.(msg);
            return { reaction: 'help_offer', message: msg };
        }
    }
    return null;
}
