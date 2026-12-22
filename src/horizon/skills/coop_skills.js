// Кооперативные навыки: лодки/вагонетки, синхронный сон, тушение огня ведром, стелс и этикет Незера (1.21.6 <-> 26.3).

import Vec3 from 'vec3';
import { SKILL_CODES, makeSkillResult, withTimeout } from '../skill_result.js';
import { getDimensionName } from '../world_memory.js';
import { runServerSlashCommand } from '../server_commands.js';
import {
    walkToNear,
    pickupItems,
    fightMobSmart,
} from '../horizon_skills.js';

const HOSTILE_NAMES = new Set([
    'zombie', 'zombie_villager', 'husk', 'drowned', 'skeleton', 'stray', 'bogged',
    'creeper', 'spider', 'cave_spider', 'enderman', 'witch', 'slime', 'magma_cube',
    'blaze', 'ghast', 'wither_skeleton', 'piglin_brute', 'hoglin', 'zoglin',
    'pillager', 'vindicator', 'evoker', 'ravager', 'vex', 'phantom', 'guardian',
    'elder_guardian', 'shulker', 'silverfish', 'endermite', 'warden', 'breeze',
]);

function isHostileMob(ent) {
    if (!ent) return false;
    if (ent.name === 'enderman') {
        return ent.metadata?.[17] === true || ent.metadata?.[18] === true;
    }
    if (ent.type === 'hostile') return true;
    return Boolean(ent.name && HOSTILE_NAMES.has(ent.name));
}

const NO_WATER_BLOCKS = new Set([
    'redstone_wire', 'repeater', 'comparator', 'redstone_torch', 'redstone_wall_torch',
    'torch', 'wall_torch', 'soul_torch', 'soul_wall_torch', 'lever',
    'rail', 'powered_rail', 'detector_rail', 'activator_rail',
    'tripwire', 'tripwire_hook', 'daylight_detector',
]);

export function isChestBoatName(name) {
    if (!name) return false;
    return /_chest_(?:boat|raft)$/.test(String(name));
}

export function isTwoSeatBoatName(name) {
    if (!name) return false;
    const s = String(name);
    if (isChestBoatName(s)) return false;
    return s === 'boat' || s === 'raft' || s.endsWith('_boat') || s.endsWith('_raft');
}

export function isRideableMinecartName(name) {
    return String(name || '') === 'minecart';
}

/**
 * Проверяет занятость лодки по boat.passengers, player.entity.vehicle (ViaProxy) и мобам в радиусе 0.9 бл.
 */
export function getBoatOccupants(bot, boat, ownerName = null) {
    const passengers = [];
    const seenIds = new Set();
    const boatId = boat?.id;

    if (Array.isArray(boat?.passengers)) {
        for (const p of boat.passengers) {
            const pid = typeof p === 'object' ? p?.id : p;
            if (pid != null && !seenIds.has(pid)) {
                seenIds.add(pid);
                passengers.push(typeof p === 'object' ? p : { id: pid });
            }
        }
    }

    for (const [uname, prec] of Object.entries(bot?.players || {})) {
        const ent = prec?.entity;
        if (!ent || ent === bot.entity) continue;
        if (ent.vehicle && (ent.vehicle === boat || (boatId != null && ent.vehicle.id === boatId))) {
            if (!seenIds.has(ent.id)) {
                seenIds.add(ent.id);
                passengers.push({ id: ent.id, username: uname, entity: ent, isPlayer: true });
            }
        }
    }

    const hostiles = [];
    const passives = [];
    if (boat?.position && bot?.entities) {
        for (const ent of Object.values(bot.entities)) {
            if (!ent || ent === boat || ent === bot.entity || !ent.position) continue;
            if (ent.id != null && seenIds.has(ent.id)) continue;
            if (ent.name === 'item' || ent.type === 'object' || ent.type === 'orb') continue;
            if (isTwoSeatBoatName(ent.name) || isChestBoatName(ent.name) || isRideableMinecartName(ent.name)) continue;
            const d = boat.position.distanceTo(ent.position);
            if (d <= 0.9) {
                if (ent.type === 'player') {
                    seenIds.add(ent.id);
                    passengers.push({ id: ent.id, username: ent.username, entity: ent, isPlayer: true });
                } else if (isHostileMob(ent)) {
                    hostiles.push(ent);
                } else {
                    passives.push(ent);
                }
            }
        }
    }

    const ownerInBoat = Boolean(
        ownerName && passengers.some(p => p.username === ownerName || p.entity?.username === ownerName)
    );
    const total = passengers.length + hostiles.length + passives.length;
    return { passengers, hostiles, passives, ownerInBoat, total };
}

async function approachBoatForMount(bot, boat, maxMs = 4500) {
    if (!bot?.entity?.position || !boat?.position) return;
    if (bot.entity.position.distanceTo(boat.position) <= 2.9) return;
    const inWater = Boolean(bot.entity.isInWater || bot.blockAt?.(bot.entity.position.floored())?.name?.includes('water'));
    if (!inWater) {
        await walkToNear(bot, boat.position, 2.2, maxMs);
        if (bot.entity.position.distanceTo(boat.position) <= 3.1) return;
    }
    const deadline = Date.now() + Math.min(maxMs, 3500);
    try {
        while (!bot.interrupt_code && Date.now() < deadline && boat?.position && bot.entity?.position) {
            const d = bot.entity.position.distanceTo(boat.position);
            if (d <= 2.75) break;
            const dx = boat.position.x - bot.entity.position.x;
            const dz = boat.position.z - bot.entity.position.z;
            await bot.look?.(Math.atan2(-dx, -dz), 0, true).catch(() => {});
            bot.setControlState?.('forward', true);
            bot.setControlState?.('sprint', true);
            const atWater = Boolean(bot.entity.isInWater || bot.blockAt?.(bot.entity.position.floored())?.name?.includes('water'));
            bot.setControlState?.('jump', atWater);
            await new Promise(r => setTimeout(r, 80));
        }
    } finally {
        bot.clearControlStates?.();
    }
}

async function tryMountVehicleEntity(bot, boat) {
    bot.pathfinder?.setGoal?.(null);
    bot.clearControlStates?.();
    bot.setControlState?.('sneak', false);
    bot.setControlState?.('jump', false);
    // Явно сбрасываем серверный флаг sneak (player_input 1.21.6), иначе AbstractBoat.interact отвергнет посадку!
    if (typeof bot._client?.write === 'function') {
        try {
            bot._client.write('player_input', {
                inputs: {
                    forward: false,
                    backward: false,
                    left: false,
                    right: false,
                    jump: false,
                    sneak: false,
                    sprint: false,
                },
            });
            await new Promise(r => setTimeout(r, 60));
        } catch {
            // ignore on older protocol
        }
    }
    if (boat?.position && typeof bot.lookAt === 'function') {
        await bot.lookAt(boat.position.offset(0, 0.25, 0), true).catch(() => {});
    }

    const waitMount = (triggerFn, waitMs = 800) => new Promise((resolve) => {
        let settled = false;
        const finish = () => {
            if (!settled) {
                settled = true;
                clearTimeout(t);
                bot.removeListener?.('mount', finish);
                resolve(Boolean(bot.vehicle));
            }
        };
        const t = setTimeout(finish, waitMs);
        t.unref?.();
        bot.once?.('mount', finish);
        Promise.resolve(triggerFn()).then(() => {
            if (bot.vehicle) finish();
        }).catch(() => finish());
    });

    if (typeof bot.mount === 'function') {
        await waitMount(() => bot.mount(boat), 850);
    }
    if (!bot.vehicle && typeof bot._client?.write === 'function' && boat?.id != null) {
        // Попытка 2: INTERACT_AT (mouse: 2, x/y/z + hand: 0) — прямое соответствие Horizon 26.3 S::Interact
        await waitMount(() => {
            bot._client.write('use_entity', {
                target: boat.id,
                mouse: 2,
                x: 0,
                y: 0.25,
                z: 0,
                hand: 0,
                sneaking: false,
            });
        }, 700);
    }
    if (!bot.vehicle && typeof bot._client?.write === 'function' && boat?.id != null) {
        // Попытка 3: INTERACT (mouse: 0, hand: 0)
        await waitMount(() => {
            bot._client.write('use_entity', {
                target: boat.id,
                mouse: 0,
                hand: 0,
                sneaking: false,
            });
        }, 650);
    }
    if (!bot.vehicle) {
        const dist = (bot.entity?.position && boat?.position) ? bot.entity.position.distanceTo(boat.position).toFixed(2) : '?';
        console.log(`[HorizonBoat] mount failed: boatId=${boat?.id} name=${boat?.name} dist=${dist} held=${bot.heldItem?.name || 'empty'}`);
    }
    return Boolean(bot.vehicle);
}

/**
 * Умная установка одиночного блока или лодки рядом с хозяином/ботом (не в собственные ноги!).
 */
export async function placeBlockNearSmart(bot, itemOrBlock, ownerName = null) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }
    const want = String(itemOrBlock || '').replace(/^minecraft:/, '').trim();
    if (!want) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.INVALID_ARGS, message: 'Не указан предмет для установки.' });
    }
    const inv = bot.inventory?.items?.() || [];
    const ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;

    // Особый случай: лодка ставится через activateItem на ближайшую воду/поверхность
    if (isTwoSeatBoatName(want) || isChestBoatName(want)) {
        const boatItem = inv.find(i => i?.name === want || isTwoSeatBoatName(i?.name));
        if (!boatItem) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.MISSING_ITEM,
                message: 'У меня в инвентаре нет лодки, чтобы поставить её.',
            });
        }
        const beforeIds = new Set(
            Object.values(bot.entities || {})
                .filter(e => e?.id != null && (isTwoSeatBoatName(e.name) || isChestBoatName(e.name)))
                .map(e => e.id)
        );
        const anchor = ownerEnt?.position || bot.entity.position;
        if (bot.entity.position.distanceTo(anchor) > 4.2) {
            await walkToNear(bot, anchor, 2.5, 5000);
        }
        try {
            await bot.equip?.(boatItem, 'hand');
            const base = anchor.floored();
            let aimPt = null;
            for (let r = 1; r <= 4 && !aimPt; r++) {
                for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r]]) {
                    for (let dy = 1; dy >= -2; dy--) {
                        const p = base.offset(dx, dy, dz);
                        const b = bot.blockAt?.(p);
                        const above = bot.blockAt?.(p.offset(0, 1, 0));
                        if ((b?.name === 'water' || b?.name === 'flowing_water') &&
                            (!above || above.name === 'air' || above.name === 'cave_air')) {
                            aimPt = p.offset(0.5, 0.85, 0.5);
                            break;
                        }
                    }
                    if (aimPt) break;
                }
            }
            if (!aimPt) {
                aimPt = base.offset(2, 0, 0).offset(0.5, 0.2, 0.5);
            }
            if (bot.entity.position.distanceTo(aimPt) > 4.3) {
                await walkToNear(bot, aimPt, 3.0, 4000);
            }
            await bot.lookAt?.(aimPt, true);
            await new Promise(r => setTimeout(r, 70));
            bot.activateItem?.();
            await new Promise(r => setTimeout(r, 120));
            bot.deactivateItem?.();
            const waitEnd = Date.now() + 900;
            while (Date.now() < waitEnd) {
                const spawned = Object.values(bot.entities || {}).find(e =>
                    e?.id != null && !beforeIds.has(e.id) && (isTwoSeatBoatName(e.name) || isChestBoatName(e.name))
                );
                if (spawned) {
                    return makeSkillResult({ ok: true, code: SKILL_CODES.OK, message: 'Поставил лодку рядом!' });
                }
                await new Promise(r => setTimeout(r, 90));
            }
        } catch {
            // fallback error below
        }
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.FAILED,
            message: 'Не получилось поставить лодку — подойди ближе к открытой воде.',
        });
    }

    // Обычный блок (верстак, печка, сундук, кровать, факел и т.д.)
    const item = inv.find(i => i?.name === want) ||
        inv.find(i => want === 'bed' && i?.name?.endsWith('_bed')) ||
        inv.find(i => want === 'log' && i?.name?.endsWith('_log')) ||
        inv.find(i => want === 'planks' && i?.name?.endsWith('_planks'));
    if (!item) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: `У меня в инвентаре нет нужного блока (${want}), чтобы поставить его.`,
        });
    }

    const anchor = (ownerEnt?.position && bot.entity.position.distanceTo(ownerEnt.position) <= 12)
        ? ownerEnt.position.floored()
        : bot.entity.position.floored();
    if (bot.entity.position.distanceTo(anchor) > 4.2) {
        await walkToNear(bot, anchor, 2.2, 5000);
    }

    const botFloor = bot.entity.position.floored();
    const ownerFloor = ownerEnt?.position ? ownerEnt.position.floored() : null;
    const isOccupiedByBody = (p) => {
        if (Math.abs(p.x - botFloor.x) === 0 && Math.abs(p.z - botFloor.z) === 0 && Math.abs(p.y - botFloor.y) <= 1) return true;
        if (ownerFloor && Math.abs(p.x - ownerFloor.x) === 0 && Math.abs(p.z - ownerFloor.z) === 0 && Math.abs(p.y - ownerFloor.y) <= 1) return true;
        return false;
    };

    const offsets = [
        [1, 0], [-1, 0], [0, 1], [0, -1],
        [1, 1], [-1, 1], [1, -1], [-1, -1],
        [2, 0], [-2, 0], [0, 2], [0, -2],
    ];
    let targetSpot = null;
    for (const [dx, dz] of offsets) {
        for (const dy of [0, 1, -1]) {
            const p = anchor.offset(dx, dy, dz);
            if (isOccupiedByBody(p)) continue;
            const cur = bot.blockAt?.(p);
            const below = bot.blockAt?.(p.offset(0, -1, 0));
            const isAir = !cur || cur.name === 'air' || cur.name === 'cave_air' || cur.name === 'short_grass' || cur.name === 'grass' || cur.name === 'tall_grass';
            if (isAir && below && below.boundingBox === 'block' && below.name !== 'air') {
                targetSpot = { pos: p, support: below };
                break;
            }
        }
        if (targetSpot) break;
    }

    if (!targetSpot) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.BLOCKED,
            message: 'Не нашёл ровного свободного места рядом, чтобы поставить блок.',
        });
    }

    if (bot.entity.position.distanceTo(targetSpot.pos) > 4.2) {
        await walkToNear(bot, targetSpot.pos, 2.2, 4000);
    }

    try {
        await bot.equip?.(item, 'hand');
        if (typeof bot.lookAt === 'function') {
            await bot.lookAt(targetSpot.support.position.offset(0.5, 1.0, 0.5), true);
        }
        await bot.placeBlock?.(targetSpot.support, new Vec3(0, 1, 0));
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            pos: targetSpot.pos,
            message: `Поставил блок рядом на [${targetSpot.pos.x}, ${targetSpot.pos.y}, ${targetSpot.pos.z}]!`,
        });
    } catch (err) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.FAILED,
            message: `Не удалось поставить блок: ${err?.message || 'место занято'}.`,
        });
    }
}

async function placeSpareBoatOnWater(bot, aroundPos) {
    if (!bot?.entity?.position || typeof bot._client?.write !== 'function') return null;
    const invBoat = () => (bot.inventory?.items?.() || []).find(i => isTwoSeatBoatName(i?.name));
    let item = invBoat();
    if (!item && bot._horizonHasOp !== false) {
        const botName = bot.username || 'HorizonBot';
        const gRes = await runServerSlashCommand(bot, `/give ${botName} minecraft:oak_boat 1`, { timeoutMs: 1800 }).catch(() => null);
        if (gRes?.ok) {
            await new Promise(r => setTimeout(r, 180));
            item = invBoat();
        }
    }
    if (!item) return null;
    const beforeIds = new Set(
        Object.values(bot.entities || {})
            .filter(e => e?.id != null && isTwoSeatBoatName(e.name))
            .map(e => e.id)
    );
    try {
        await bot.equip?.(item, 'hand');
        const origin = (aroundPos || bot.entity.position).floored();
        let aimWater = null;
        for (let r = 1; r <= 3 && !aimWater; r++) {
            for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r]]) {
                const p = origin.offset(dx, 0, dz);
                const b = bot.blockAt?.(p);
                const above = bot.blockAt?.(p.offset(0, 1, 0));
                if ((b?.name === 'water' || b?.name === 'flowing_water') &&
                    (!above || above.name === 'air' || above.name === 'cave_air')) {
                    aimWater = p.offset(0.5, 0.8, 0.5);
                    break;
                }
            }
        }
        const lookPt = aimWater || bot.entity.position.offset(1.8, -0.4, 0);
        await bot.lookAt?.(lookPt, true);
        await new Promise(r => setTimeout(r, 70));
        bot.activateItem?.();
        await new Promise(r => setTimeout(r, 120));
        bot.deactivateItem?.();
        const waitEnd = Date.now() + 900;
        while (Date.now() < waitEnd) {
            const spawned = Object.values(bot.entities || {}).find(e =>
                e?.id != null && !beforeIds.has(e.id) && isTwoSeatBoatName(e.name) &&
                e.position && bot.entity.position.distanceTo(e.position) <= 8
            );
            if (spawned) return spawned;
            await new Promise(r => setTimeout(r, 90));
        }
    } catch {
        // ignore place failure
    }
    return null;
}

export function sanitizeBotVehicle(bot) {
    const v = bot?.vehicle;
    if (!v) return null;
    const pos = bot.entity?.position;
    const gone = v.isValid === false ||
        (v.id != null && bot.entities && !bot.entities[v.id]) ||
        (v.position && pos && pos.distanceTo(v.position) > 4.5);
    if (gone) {
        bot.vehicle = null;
        bot._horizonExplicitBoat = false;
        return null;
    }
    return v;
}

export function isBotBoatDriver(bot) {
    const v = sanitizeBotVehicle(bot);
    if (!v) return false;
    if (Array.isArray(v.passengers) && v.passengers.length > 0) {
        const first = v.passengers[0];
        const firstId = typeof first === 'object' ? first?.id : first;
        if (firstId != null && bot.entity?.id != null) {
            return firstId === bot.entity.id;
        }
    }
    // Если владелец сидит в этой же лодке — в Horizon он всегда хост/водитель
    for (const prec of Object.values(bot.players || {})) {
        const pe = prec?.entity;
        if (pe && pe !== bot.entity && pe.vehicle && (pe.vehicle === v || pe.vehicle.id === v.id)) {
            return false;
        }
    }
    return true;
}

/**
 * Посадка в ближайшую 2-местную лодку (или вагонетку) рядом с хозяином.
 */
export async function mountBoatSmart(bot, ownerName = null, opts = {}) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }
    if (sanitizeBotVehicle(bot)) {
        if (!opts.autoFollow) bot._horizonExplicitBoat = true;
        return makeSkillResult({ ok: true, code: SKILL_CODES.OK, message: 'Я уже сижу в транспорте.' });
    }

    const preferMinecart = Boolean(opts.preferMinecart);
    const preferDriver = Boolean(opts.preferDriver);
    const maxDist = Number(opts.maxDist) || 18;
    const ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;

    // Проверка: не сидит ли хозяин в 1-местной лодке с сундуком
    if (!preferMinecart && ownerEnt?.vehicle && isChestBoatName(ownerEnt.vehicle.name)) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.BLOCKED,
            message: 'В лодке с сундуком только 1 место — я не помещусь. Могу скрафтить вторую обычную лодку!',
        });
    }

    const entities = Object.values(bot.entities || {});
    let chestBoatOnly = false;
    const candidates = [];

    for (const ent of entities) {
        if (!ent?.position || ent === bot.entity) continue;
        const d = bot.entity.position.distanceTo(ent.position);
        if (d > maxDist) continue;
        if (preferMinecart) {
            if (isRideableMinecartName(ent.name)) candidates.push({ ent, d });
        } else {
            if (isChestBoatName(ent.name)) {
                chestBoatOnly = true;
                continue;
            }
            if (isTwoSeatBoatName(ent.name)) {
                const occ = getBoatOccupants(bot, ent, ownerName);
                candidates.push({ ent, d, occ });
            }
        }
    }

    if (candidates.length === 0) {
        if (!preferMinecart && opts.allowSpawnBoat) {
            const spawned = await placeSpareBoatOnWater(bot, ownerEnt?.position || bot.entity.position);
            if (spawned) {
                await approachBoatForMount(bot, spawned, 3500);
                const okSpawn = await tryMountVehicleEntity(bot, spawned);
                if (okSpawn) {
                    if (!opts.autoFollow) bot._horizonExplicitBoat = true;
                    return makeSkillResult({
                        ok: true,
                        code: SKILL_CODES.OK,
                        driver: true,
                        message: 'Поставил лодку на воду и сел за руль! Говори, куда плыть.',
                    });
                }
            }
        }
        if (chestBoatOnly) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.BLOCKED,
                message: 'Рядом только лодка с сундуком (1 место) — в неё вдвоём не сесть. Могу скрафтить обычную лодку!',
            });
        }
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: preferMinecart ? 'Рядом нет свободной вагонеткой.' : 'Рядом нет подходящей 2-местной лодки.',
        });
    }

    // Приоритет: если нужен руль — сначала пустая лодка; иначе лодка хозяина, затем ближайшая пустая
    candidates.sort((a, b) => {
        if (preferDriver && !preferMinecart) {
            const aEmpty = (a.occ?.total || 0) === 0 ? 1 : 0;
            const bEmpty = (b.occ?.total || 0) === 0 ? 1 : 0;
            if (aEmpty !== bEmpty) return bEmpty - aEmpty;
        }
        const aOwn = a.occ?.ownerInBoat ? 1 : 0;
        const bOwn = b.occ?.ownerInBoat ? 1 : 0;
        if (aOwn !== bOwn) return bOwn - aOwn;
        return a.d - b.d;
    });

    const target = candidates[0];
    const boat = target.ent;
    const maxSeats = preferMinecart ? 1 : 2;
    const occ = target.occ || getBoatOccupants(bot, boat, ownerName);

    // Подойти/подплыть ближе к лодке заранее
    await approachBoatForMount(bot, boat, 5000);

    // Если место занято враждебным мобом — сначала устранить его
    if (occ.hostiles.length > 0 && occ.total >= maxSeats) {
        const enemy = occ.hostiles[0];
        try {
            await fightMobSmart(bot, enemy.name, 1, 8, { silent: true, targetEntity: enemy });
        } catch {
            // ignore
        }
        const recheck = getBoatOccupants(bot, boat, ownerName);
        if (recheck.hostiles.length > 0 && recheck.total >= maxSeats) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.BLOCKED,
                message: `В лодке сидит враг (${enemy.name}) — не удалось освободить место.`,
            });
        }
    } else if (occ.passives.length > 0 && occ.total >= maxSeats) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.BLOCKED,
            message: `Место в лодке занято мирным мобом (${occ.passives[0].name}), освободи его сначала.`,
        });
    } else if (occ.total >= maxSeats) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.BLOCKED,
            message: preferMinecart ? 'Эта вагонетка уже занята.' : 'В этой лодке уже заняты оба места.',
        });
    }

    let mounted = false;
    try {
        mounted = await tryMountVehicleEntity(bot, boat);
    } catch (err) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.FAILED,
            message: `Не удалось сесть в транспорт: ${err?.message || 'ошибка посадки'}.`,
        });
    }

    // В Horizon Rust (lan_vehicles.rs:343) сервер не пускает гостя в лодку, где уже сидит хост-игрок.
    // Пробуем запасную пустую лодку рядом или ставим свою рядом на воду и садимся за руль!
    if (!mounted && !preferMinecart) {
        const emptyAlt = candidates.find(c => c.ent !== boat && (c.occ?.total || 0) === 0);
        if (emptyAlt) {
            await approachBoatForMount(bot, emptyAlt.ent, 4000);
            mounted = await tryMountVehicleEntity(bot, emptyAlt.ent);
        }
        if (!mounted && opts.allowSpawnBoat !== false && !opts.autoFollow) {
            const spawned = await placeSpareBoatOnWater(bot, ownerEnt?.position || bot.entity.position);
            if (spawned) {
                await approachBoatForMount(bot, spawned, 3500);
                mounted = await tryMountVehicleEntity(bot, spawned);
                if (mounted) {
                    bot._horizonExplicitBoat = true;
                    return makeSkillResult({
                        ok: true,
                        code: SKILL_CODES.OK,
                        driver: true,
                        message: occ.ownerInBoat
                            ? 'В Horizon вдвоём в одну лодку с хостом не пускает — поставил свою лодку рядом и сел за руль! Говори, куда плыть.'
                            : 'Поставил лодку рядом и сел за руль! Говори, куда плыть.',
                    });
                }
            }
        }
    }

    if (!mounted || !bot.vehicle) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.BLOCKED,
            message: occ.ownerInBoat
                ? 'Сервер не пустил вторым в твою лодку — выйди из неё на секунду, чтобы я сел за руль, или поставь вторую лодку рядом!'
                : 'Не удалось сесть в лодку — подойди поближе или проверь, что лодка на поверхности воды.',
        });
    }

    if (!opts.autoFollow) bot._horizonExplicitBoat = true;
    const isDriver = isBotBoatDriver(bot);
    return makeSkillResult({
        ok: true,
        code: SKILL_CODES.OK,
        driver: isDriver,
        message: preferMinecart
            ? 'Сел в вагонетку!'
            : (isDriver
                ? 'Сел за руль лодки! Говори, куда плыть («плыви к деревне», «плыви к ближайшему острову», «плыви вперёд/влево/вправо/назад»).'
                : 'Сел в лодку! Поплыли!'),
    });
}

/**
 * Надёжный выход из лодки/вагонетки в 1.21.6 (player_input sneak -> фоллбэк bot.dismount).
 */
export async function dismountBoatSmart(bot, opts = {}) {
    bot._horizonExplicitBoat = false;
    if (!bot?.vehicle) {
        return makeSkillResult({ ok: true, code: SKILL_CODES.OK, message: 'Я и так не в транспорте.' });
    }
    const holdMs = Number(opts.holdMs) || 150;
    bot._horizonDismounting = true;
    bot._horizonAllowSneak = true;
    try {
        bot.setControlState?.('sneak', true);
        await new Promise(r => setTimeout(r, holdMs));
        bot.setControlState?.('sneak', false);
        if (bot.vehicle != null && typeof bot.dismount === 'function') {
            try {
                await bot.dismount();
            } catch {
                // ignore
            }
        }
    } finally {
        bot.setControlState?.('sneak', false);
        bot._horizonAllowSneak = Boolean(bot._horizonStealthMode);
        bot._horizonDismounting = false;
    }

    return makeSkillResult({
        ok: bot.vehicle == null,
        code: bot.vehicle == null ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        message: bot.vehicle == null ? 'Вылез из транспорта.' : 'Не удалось вылезти из транспорта.',
    });
}

function isBoatWaterBlock(blk) {
    const n = String(blk?.name || '');
    return n === 'water' || n === 'flowing_water' || n === 'seagrass' || n === 'tall_seagrass' ||
        n === 'kelp' || n === 'kelp_plant' || n === 'bubble_column';
}

function isBoatPassableAir(blk) {
    if (!blk || !blk.name) return true;
    return blk.name === 'air' || blk.name === 'cave_air' || blk.name === 'void_air';
}

function isBoatSolidObstacle(blk) {
    if (!blk || !blk.name) return false;
    if (isBoatPassableAir(blk) || isBoatWaterBlock(blk)) return false;
    return blk.boundingBox === 'block' || blk.name === 'lily_pad' || blk.name.includes('ice');
}

function getBoatWaterSurfaceY(bot, x, z, refY) {
    if (typeof bot?.blockAt !== 'function') return refY;
    const fx = Math.floor(x);
    const fz = Math.floor(z);
    const baseY = Math.floor(refY);
    for (let dy = 2; dy >= -3; dy--) {
        const y = baseY + dy;
        const b = bot.blockAt(new Vec3(fx, y, fz));
        if (isBoatWaterBlock(b)) {
            const above = bot.blockAt(new Vec3(fx, y + 1, fz));
            if (isBoatPassableAir(above)) {
                const nominalY = y + 0.65;
                return Math.abs(refY - nominalY) <= 0.45 ? refY : nominalY;
            }
        }
    }
    return null;
}

function isBoatHullClearAt(bot, x, y, z) {
    if (typeof bot?.blockAt !== 'function') return true;
    const half = 0.72;
    const checkPts = [
        [x, z],
        [x + half, z], [x - half, z],
        [x, z + half], [x, z - half],
        [x + half * 0.7, z + half * 0.7],
        [x - half * 0.7, z + half * 0.7],
        [x + half * 0.7, z - half * 0.7],
        [x - half * 0.7, z - half * 0.7],
    ];
    const fy = Math.floor(y + 0.15);
    const fyHead = Math.floor(y + 1.05);
    for (const [px, pz] of checkPts) {
        const fx = Math.floor(px);
        const fz = Math.floor(pz);
        const bHull = bot.blockAt(new Vec3(fx, fy, fz));
        const bHead = bot.blockAt(new Vec3(fx, fyHead, fz));
        if (isBoatSolidObstacle(bHull) || isBoatSolidObstacle(bHead)) return false;
    }
    return true;
}

function wrapDeg180(deg) {
    let d = ((deg + 180) % 360 + 360) % 360 - 180;
    return d;
}

/**
 * Выбирает свободный курс лодки с обходом препятствий по 7 лучам (0, ±25, ±55, ±90°).
 * Возвращает { yawDeg, blockedAll, clearance } (в системе Horizon/MC: dx = -sin(yaw), dz = cos(yaw)).
 */
export function chooseBoatSteerAngle(bot, pos, desiredYawDeg, lookAhead = 6.0) {
    const offsets = [0, 25, -25, 55, -55, 90, -90];
    let best = null;
    for (const off of offsets) {
        const candYaw = wrapDeg180(desiredYawDeg + off);
        const rad = candYaw * Math.PI / 180;
        const ux = -Math.sin(rad);
        const uz = Math.cos(rad);
        let clearDist = 0;
        for (let step = 1.2; step <= lookAhead; step += 1.2) {
            const tx = pos.x + ux * step;
            const tz = pos.z + uz * step;
            const wy = getBoatWaterSurfaceY(bot, tx, tz, pos.y);
            if (wy == null) break;
            if (!isBoatHullClearAt(bot, tx, wy, tz)) break;
            clearDist = step;
        }
        const score = clearDist * 10 - Math.abs(off) * 0.15;
        if (!best || score > best.score) {
            best = { yawDeg: candYaw, off, clearDist, score };
        }
    }
    if (!best || best.clearDist < 1.2) {
        return { yawDeg: desiredYawDeg, blockedAll: true, clearance: 0 };
    }
    return { yawDeg: best.yawDeg, blockedAll: false, clearance: best.clearDist };
}

/**
 * Сканирует окрестности по воде и находит ближайший остров/берег (твёрдую сушу >= 3 блоков над водой).
 */
export function findNearestLandOnWater(bot, originPos, maxDist = 84) {
    if (!originPos || typeof bot?.blockAt !== 'function') return null;
    const waterY = Math.floor(originPos.y);
    let bestLand = null;
    let bestDist = Infinity;

    for (let deg = 0; deg < 360; deg += 15) {
        const rad = deg * Math.PI / 180;
        const ux = -Math.sin(rad);
        const uz = Math.cos(rad);
        for (let r = 6; r <= maxDist; r += 3) {
            const x = Math.floor(originPos.x + ux * r);
            const z = Math.floor(originPos.z + uz * r);
            const blk = bot.blockAt(new Vec3(x, waterY, z));
            if (!blk) break; // незагруженный чанк
            if (isBoatSolidObstacle(blk) && !blk.name.includes('ice') && blk.name !== 'lily_pad') {
                const above = bot.blockAt(new Vec3(x, waterY + 1, z));
                const above2 = bot.blockAt(new Vec3(x, waterY + 2, z));
                const surfaceSolid = isBoatSolidObstacle(above) ? above : blk;
                if (surfaceSolid && isBoatPassableAir(above2)) {
                    // Убеждаемся, что это реальный остров/берег, а не одинокий столб 1x1
                    let solidNeighbors = 0;
                    for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                        const nb = bot.blockAt(new Vec3(x + nx, waterY, z + nz));
                        if (isBoatSolidObstacle(nb)) solidNeighbors++;
                    }
                    if (solidNeighbors >= 2 && r < bestDist) {
                        bestDist = r;
                        bestLand = new Vec3(x + 0.5, waterY, z + 0.5);
                        break;
                    }
                }
            }
        }
    }
    return bestLand;
}

/**
 * Полноценное управление лодкой в Horizon 26.3 / MC 1.21.6 через vehicle_move + steer_boat:
 * - руление влево/вправо, движение вперёд и задний ход из тупиков, 7-лучевой обход препятствий;
 * - режимы: 'structure' (/locate), 'island' (ближайший остров/берег), 'direction' (forward/backward/left/right/N/S/E/W), 'player', 'coords'.
 */
export async function sailBoatSmart(bot, mode = 'direction', targetArg = 'forward', opts = {}) {
    if (!bot?.entity?.position) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Позиция бота недоступна.' });
    }
    const ownerName = opts.ownerName || null;

    if (!sanitizeBotVehicle(bot)) {
        const mRes = await mountBoatSmart(bot, ownerName, {
            preferDriver: true,
            allowSpawnBoat: true,
        });
        if (!mRes?.ok || !bot.vehicle) {
            return mRes || makeSkillResult({ ok: false, code: SKILL_CODES.BLOCKED, message: 'Не смог сесть за руль лодки.' });
        }
    }

    if (!isBotBoatDriver(bot)) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.BLOCKED,
            message: 'Сейчас за рулём не я — выйди из лодки или дай мне отдельную лодку, чтобы я мог рулить!',
        });
    }

    if (typeof bot._client?.write !== 'function') {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Канал управления лодкой недоступен.' });
    }

    const boat = bot.vehicle;
    let bx = Number(boat.position?.x ?? bot.entity.position.x);
    let by = Number(boat.position?.y ?? bot.entity.position.y);
    let bz = Number(boat.position?.z ?? bot.entity.position.z);
    // В Mineflayer entity.yaw хранится в радианах; в протоколе MC/Horizon vehicle_move yaw — в градусах!
    const rawEntityYaw = Number(boat.yaw ?? bot.entity.yaw ?? 0);
    let byaw = Math.abs(rawEntityYaw) <= Math.PI * 2 + 0.2 ? (-rawEntityYaw * 180 / Math.PI) : rawEntityYaw;
    byaw = wrapDeg180(byaw);

    let goalPos = null;
    let goalLabel = 'цели';
    let fixedReverse = false;
    let targetTravelDist = Math.max(4, Math.min(200, Number(opts.distance) || 28));
    let exploreYawDeg = byaw;

    if (mode === 'structure') {
        const structId = String(targetArg || '#minecraft:village').trim();
        goalLabel = opts.label || structId.replace(/^#?minecraft:/, '');
        const locRes = await runServerSlashCommand(bot, `/locate structure ${structId}`, { listenMs: 3500 }).catch(() => null);
        if (!locRes?.locatedPos) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.NOT_FOUND,
                message: locRes?.message || `Не удалось найти координаты структуры ${goalLabel} через /locate.`,
            });
        }
        goalPos = new Vec3(locRes.locatedPos.x, by, locRes.locatedPos.z);
        if (!opts.silent) {
            bot.chat?.(`Нашёл ${goalLabel} на [${Math.round(goalPos.x)}, ${Math.round(goalPos.z)}] — плыву туда на лодке!`);
        }
    } else if (mode === 'island') {
        goalLabel = 'ближайшего острова';
        const ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;
        if (ownerEnt?.yaw != null) {
            exploreYawDeg = wrapDeg180(-ownerEnt.yaw * 180 / Math.PI);
        }
        goalPos = findNearestLandOnWater(bot, new Vec3(bx, by, bz), 84);
    } else if (mode === 'player') {
        const pEnt = bot.players?.[targetArg || ownerName]?.entity;
        if (!pEnt?.position) {
            return makeSkillResult({ ok: false, code: SKILL_CODES.NOT_FOUND, message: `Не вижу игрока ${targetArg || ownerName}.` });
        }
        goalPos = pEnt.position.clone();
        goalLabel = targetArg || ownerName;
    } else if (mode === 'coords') {
        const parts = String(targetArg || '').split(/[,\s]+/).map(Number).filter(Number.isFinite);
        if (parts.length < 2) {
            return makeSkillResult({ ok: false, code: SKILL_CODES.INVALID_ARGS, message: 'Укажи координаты X и Z для плавания.' });
        }
        goalPos = new Vec3(parts[0], by, parts.length >= 3 ? parts[2] : parts[1]);
        goalLabel = `[${Math.round(goalPos.x)}, ${Math.round(goalPos.z)}]`;
    } else {
        // mode === 'direction'
        const dir = String(targetArg || 'forward').toLowerCase();
        const ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;
        const baseYaw = ownerEnt?.yaw != null ? wrapDeg180(-ownerEnt.yaw * 180 / Math.PI) : byaw;
        if (dir === 'backward' || dir === 'back') {
            fixedReverse = true;
            targetTravelDist = Math.max(3, Math.min(40, Number(opts.distance) || 10));
            goalLabel = 'назад';
        } else if (dir === 'left') {
            exploreYawDeg = wrapDeg180(byaw - 90);
            goalLabel = 'налево';
        } else if (dir === 'right') {
            exploreYawDeg = wrapDeg180(byaw + 90);
            goalLabel = 'направо';
        } else if (dir === 'north') {
            exploreYawDeg = 180;
            goalLabel = 'на север';
        } else if (dir === 'south') {
            exploreYawDeg = 0;
            goalLabel = 'на юг';
        } else if (dir === 'east') {
            exploreYawDeg = -90;
            goalLabel = 'на восток';
        } else if (dir === 'west') {
            exploreYawDeg = 90;
            goalLabel = 'на запад';
        } else if (dir === 'look') {
            exploreYawDeg = baseYaw;
            goalLabel = 'куда ты смотришь';
        } else {
            exploreYawDeg = byaw;
            goalLabel = 'вперёд';
        }
        const rad = exploreYawDeg * Math.PI / 180;
        const sign = fixedReverse ? -1 : 1;
        goalPos = new Vec3(
            bx + sign * (-Math.sin(rad)) * targetTravelDist,
            by,
            bz + sign * Math.cos(rad) * targetTravelDist
        );
    }

    let serverCorrections = 0;
    let consecutiveCorrections = 0;
    const onServerVehicleMove = (pkt) => {
        if (!pkt) return;
        const sx = Number(pkt.x);
        const sy = Number(pkt.y);
        const sz = Number(pkt.z);
        if (Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(sz)) {
            bx = sx;
            by = sy;
            bz = sz;
            if (Number.isFinite(Number(pkt.yaw))) byaw = wrapDeg180(Number(pkt.yaw));
            serverCorrections++;
            consecutiveCorrections++;
        }
    };
    bot._client.on?.('vehicle_move', onServerVehicleMove);

    const maxDurationMs = Number(opts.maxDurationMs) || (mode === 'structure' ? 60000 : 35000);
    const tickMs = Number(opts.tickMs) || 50;
    const deadline = Date.now() + maxDurationMs;
    const startX = bx;
    const startZ = bz;
    let traveled = 0;
    let reverseTicks = fixedReverse ? Math.ceil(targetTravelDist / 0.18) : 0;
    let reverseTurnDir = 1;
    let lastLandScanAt = 0;
    let arrivedReason = null;

    bot._horizonExplicitBoat = true;

    try {
        while (!bot.interrupt_code && bot.vehicle && Date.now() < deadline) {
            const now = Date.now();

            if (mode === 'player') {
                const pEnt = bot.players?.[targetArg || ownerName]?.entity;
                if (pEnt?.position) {
                    goalPos = pEnt.position.clone();
                }
            }
            if (mode === 'island' && !goalPos && now - lastLandScanAt >= 500) {
                lastLandScanAt = now;
                goalPos = findNearestLandOnWater(bot, new Vec3(bx, by, bz), 84);
            }

            const distGoal = goalPos ? Math.hypot(goalPos.x - bx, goalPos.z - bz) : Infinity;
            if (mode === 'player' && distGoal <= 4.5) {
                arrivedReason = 'arrived_player';
                break;
            }
            if (mode === 'island' && goalPos && distGoal <= 4.0) {
                arrivedReason = 'arrived_island';
                break;
            }
            if ((mode === 'structure' || mode === 'coords') && distGoal <= 7.0) {
                arrivedReason = 'arrived_goal';
                break;
            }
            if (mode === 'direction' && traveled >= targetTravelDist - 0.5) {
                arrivedReason = 'arrived_dir';
                break;
            }

            let desiredYawDeg = goalPos
                ? wrapDeg180(Math.atan2(-(goalPos.x - bx), goalPos.z - bz) * 180 / Math.PI)
                : exploreYawDeg;

            let leftPaddle = false;
            let rightPaddle = false;
            let stepSpeed = 0.30;

            if (reverseTicks > 0) {
                reverseTicks--;
                const backYaw = fixedReverse ? byaw : wrapDeg180(byaw + reverseTurnDir * 6);
                byaw = backYaw;
                stepSpeed = -0.18;
                leftPaddle = false;
                rightPaddle = false;
            } else {
                const steer = chooseBoatSteerAngle(bot, new Vec3(bx, by, bz), desiredYawDeg, 6.0);
                if (steer.blockedAll || consecutiveCorrections >= 3) {
                    // Если плыли к структуре или острову и упёрлись в берег рядом с целью — причалили!
                    if (mode === 'island' && goalPos && distGoal <= 9.0) {
                        arrivedReason = 'arrived_island';
                        break;
                    }
                    if (mode === 'structure' && distGoal <= 36.0) {
                        arrivedReason = 'shore_near_structure';
                        break;
                    }
                    // Задний ход + разворот для объезда препятствия
                    reverseTicks = 10;
                    reverseTurnDir = -reverseTurnDir;
                    consecutiveCorrections = 0;
                    stepSpeed = -0.18;
                } else {
                    const deltaYaw = wrapDeg180(steer.yawDeg - byaw);
                    const maxTurn = 10;
                    const turn = Math.max(-maxTurn, Math.min(maxTurn, deltaYaw));
                    byaw = wrapDeg180(byaw + turn);
                    if (Math.abs(deltaYaw) > 35) {
                        stepSpeed = 0.16;
                    } else if (steer.clearance < 3.6) {
                        stepSpeed = 0.22;
                    } else {
                        stepSpeed = 0.32;
                    }
                    if (deltaYaw > 5) {
                        leftPaddle = true;
                        rightPaddle = false;
                    } else if (deltaYaw < -5) {
                        leftPaddle = false;
                        rightPaddle = true;
                    } else {
                        leftPaddle = true;
                        rightPaddle = true;
                    }
                }
            }

            const rad = byaw * Math.PI / 180;
            const nx = bx + (-Math.sin(rad)) * stepSpeed;
            const nz = bz + Math.cos(rad) * stepSpeed;
            const surfaceY = getBoatWaterSurfaceY(bot, nx, nz, by);
            const ny = surfaceY != null ? surfaceY : by;

            if (surfaceY != null && isBoatHullClearAt(bot, nx, ny, nz)) {
                const moved = Math.hypot(nx - bx, nz - bz);
                bx = nx;
                by = ny;
                bz = nz;
                traveled += moved;
                consecutiveCorrections = 0;
            } else {
                // Впереди берег/препятствие
                if (mode === 'island' && goalPos && distGoal <= 9.0) {
                    arrivedReason = 'arrived_island';
                    break;
                }
                if (mode === 'structure' && distGoal <= 36.0) {
                    arrivedReason = 'shore_near_structure';
                    break;
                }
                if (!fixedReverse) {
                    reverseTicks = 10;
                    reverseTurnDir = -reverseTurnDir;
                } else {
                    arrivedReason = 'blocked_reverse';
                    break;
                }
            }

            try {
                bot._client.write('steer_boat', { leftPaddle, rightPaddle });
                bot._client.write('vehicle_move', {
                    x: bx,
                    y: by,
                    z: bz,
                    yaw: byaw,
                    pitch: 0,
                    onGround: false,
                });
            } catch {
                break;
            }
            if (boat.position?.set) {
                boat.position.set(bx, by, bz);
            }
            await new Promise(r => setTimeout(r, tickMs));
        }
    } finally {
        bot._client.removeListener?.('vehicle_move', onServerVehicleMove);
        bot._client.off?.('vehicle_move', onServerVehicleMove);
        try {
            bot._client.write('steer_boat', { leftPaddle: false, rightPaddle: false });
        } catch {
            // ignore
        }
    }

    const distMoved = Math.round(Math.hypot(bx - startX, bz - startZ));
    const coords = `[${Math.round(bx)}, ${Math.round(bz)}]`;
    if (arrivedReason === 'arrived_island') {
        return makeSkillResult({ ok: true, code: SKILL_CODES.OK, pos: { x: bx, y: by, z: bz }, message: `Приплыли к ближайшему острову/берегу ${coords} (проплыл ${distMoved} бл.)!` });
    }
    if (arrivedReason === 'shore_near_structure') {
        return makeSkillResult({ ok: true, code: SKILL_CODES.OK, pos: { x: bx, y: by, z: bz }, message: `Причалил у берега рядом с ${goalLabel} (${coords}) — дальше по суше!` });
    }
    if (arrivedReason === 'arrived_goal' || arrivedReason === 'arrived_player' || arrivedReason === 'arrived_dir') {
        return makeSkillResult({ ok: true, code: SKILL_CODES.OK, pos: { x: bx, y: by, z: bz }, message: `Доплыл (${goalLabel}) до ${coords} (${distMoved} бл.)!` });
    }
    if (distMoved >= 3) {
        return makeSkillResult({ ok: true, code: SKILL_CODES.OK, pos: { x: bx, y: by, z: bz }, message: `Проплыл ${distMoved} бл. в сторону ${goalLabel}, остановился на ${coords}.` });
    }
    return makeSkillResult({
        ok: false,
        code: SKILL_CODES.BLOCKED,
        pos: { x: bx, y: by, z: bz },
        message: `Не получилось проплыть (${goalLabel}) — проверь, что лодка на открытой воде (коррекций сервера: ${serverCorrections}).`,
    });
}

/**
 * Разрушает и подбирает пустую лодку, только если в ней 0 пассажиров и хозяин отошёл > 1.5 бл.
 */
export async function pickupBoatSmart(bot, ownerName = null) {
    if (bot.vehicle) {
        await dismountBoatSmart(bot);
    }
    const boats = Object.values(bot.entities || {})
        .filter(e => e?.position && (isTwoSeatBoatName(e.name) || isChestBoatName(e.name)))
        .map(e => ({ ent: e, d: bot.entity.position.distanceTo(e.position) }))
        .filter(x => x.d <= 12)
        .sort((a, b) => a.d - b.d);

    if (boats.length === 0) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.NOT_FOUND, message: 'Рядом нет лодки, чтобы забрать.' });
    }

    const boat = boats[0].ent;
    const occ = getBoatOccupants(bot, boat, ownerName);
    if (occ.total > 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.BLOCKED,
            message: 'В лодке ещё кто-то сидит — сначала вылезь из неё.',
        });
    }

    const ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;
    if (ownerEnt?.position && ownerEnt.position.distanceTo(boat.position) <= 1.5) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.UNSAFE,
            message: 'Отойди чуть дальше от лодки (> 1.5 бл.), чтобы я тебя не задел.',
        });
    }

    if (bot.entity.position.distanceTo(boat.position) > 3.2) {
        await walkToNear(bot, boat.position, 2.2, 5000);
    }

    // Берём топор или пустую руку (не портим кирку/меч)
    const axe = (bot.inventory?.items?.() || []).find(i => i.name?.endsWith('_axe'));
    try {
        if (axe) await bot.equip?.(axe, 'hand');
        else if (bot.heldItem && /_(pickaxe|sword|shovel|hoe)$/.test(bot.heldItem.name || '')) {
            await bot.unequip?.('hand');
        }
    } catch {
        // ignore
    }

    for (let i = 0; i < 6; i++) {
        if (bot.interrupt_code) break;
        if (boat.isValid === false || !bot.entities?.[boat.id]) break;
        try {
            await bot.lookAt?.(boat.position.offset(0, 0.3, 0), true);
            await bot.attack?.(boat);
        } catch {
            break;
        }
        await new Promise(r => setTimeout(r, 120));
    }
    const dropFilter = String(boat.name || '').includes('raft') ? 'raft' : 'boat';
    await pickupItems(bot, dropFilter, 6).catch(() => {});

    const broken = !bot.entities?.[boat.id] || boat.isValid === false;
    return makeSkillResult({
        ok: broken,
        code: broken ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        message: broken ? 'Забрал лодку в инвентарь.' : 'Не удалось сломать лодку.',
    });
}

/**
 * Синхронный сон с хозяином (строго Overworld, ночь/гроза, нет врагов <= 8 бл., свободная или походная кровать).
 */
export async function sleepWithOwnerSmart(bot, ownerName = null) {
    const dim = getDimensionName(bot);
    if (!dim.includes('overworld')) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.UNSAFE,
            message: 'В Незере и Энде кровати взрываются! Спать можно только в обычном мире.',
        });
    }

    const tod = Number(bot?.time?.timeOfDay ?? 0);
    const isNight = tod >= 12541 && tod <= 23458;
    const isThunder = Boolean((bot?.thunderState ?? 0) > 0);
    if (!isNight && !isThunder) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.BLOCKED,
            message: 'Сейчас день и нет грозы — лечь спать пока нельзя.',
        });
    }

    // Проверка врагов в радиусе 8 бл.
    const nearbyEnemy = Object.values(bot.entities || {}).find(e =>
        e && e !== bot.entity && e.position && isHostileMob(e) &&
        bot.entity.position.distanceTo(e.position) <= 8
    );
    if (nearbyEnemy) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.UNSAFE,
            message: `Рядом враг (${nearbyEnemy.name}, <= 8 бл.) — спать сейчас небезопасно!`,
        });
    }

    // Поиск свободной кровати (occupied !== true)
    const bedPositions = typeof bot.findBlocks === 'function'
        ? bot.findBlocks({
            matching: (blk) => Boolean(blk?.name && blk.name.endsWith('_bed')),
            maxDistance: 16,
            count: 8,
        })
        : [];

    let freeBed = null;
    const allEntities = Object.values(bot.entities || {});
    for (const pos of bedPositions) {
        const blk = bot.blockAt?.(pos);
        if (!blk) continue;
        const props = typeof blk.getProperties === 'function' ? blk.getProperties() : (blk._properties || {});
        if (props.occupied === true || props.occupied === 'true') continue;
        // Дополнительная проверка: не спит ли на кровати хозяин, другой игрок или житель (villager)
        const ownerEnt = ownerName ? bot.players?.[ownerName]?.entity : null;
        if (ownerEnt?.position && ownerEnt.position.distanceTo(blk.position) < 1.8 && ownerEnt.pose === 'sleeping') {
            continue;
        }
        const sleeper = allEntities.find(e =>
            e && e.id !== bot.entity?.id && e.position && e.position.distanceTo(blk.position) < 1.8 &&
            (e.pose === 'sleeping' || e.metadata?.[6] === 2)
        );
        if (sleeper) continue;
        freeBed = blk;
        break;
    }

    let placedPortableBedPos = null;
    if (!freeBed) {
        let invBed = (bot.inventory?.items?.() || []).find(i => i.name?.endsWith('_bed'));
        if (!invBed && bot._horizonHasOp !== false && typeof bot._client?.write === 'function') {
            const botName = bot.username || 'HorizonBot';
            const gRes = await runServerSlashCommand(bot, `/give ${botName} minecraft:red_bed 1`, { timeoutMs: 1800 }).catch(() => null);
            if (gRes?.ok) {
                await new Promise(r => setTimeout(r, 180));
                invBed = (bot.inventory?.items?.() || []).find(i => i.name?.endsWith('_bed'));
            }
        }
        if (!invBed) {
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.NOT_FOUND,
                message: 'Свободной кровати рядом нет (кровать хозяина не трогаю), а походной кровати в инвентаре нет.',
            });
        }
        // Ищем ровный пол рядом, чтобы поставить походную кровать
        const base = bot.entity.position.floored();
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [2, 0], [0, 2]]) {
            const floorBlk = bot.blockAt?.(base.offset(dx, -1, dz));
            const footBlk = bot.blockAt?.(base.offset(dx, 0, dz));
            const headFloor = bot.blockAt?.(base.offset(dx + 1, -1, dz));
            const headAir = bot.blockAt?.(base.offset(dx + 1, 0, dz));
            if (floorBlk?.boundingBox === 'block' && headFloor?.boundingBox === 'block' &&
                (!footBlk || footBlk.name === 'air') && (!headAir || headAir.name === 'air')) {
                try {
                    await bot.equip?.(invBed, 'hand');
                    await bot.look?.(-Math.PI / 2, 0, true); // ориентируем изголовье строго по +X
                    await bot.placeBlock?.(floorBlk, new Vec3(0, 1, 0));
                    placedPortableBedPos = base.offset(dx, 0, dz);
                    freeBed = bot.blockAt?.(placedPortableBedPos) || { name: invBed.name, position: placedPortableBedPos };
                    break;
                } catch {
                    // try next spot
                }
            }
        }
    }

    if (!freeBed) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: 'Не удалось найти свободную кровать или место для походной кровати.',
        });
    }

    if (bot.entity.position.distanceTo(freeBed.position) > 3.2) {
        await walkToNear(bot, freeBed.position, 2.0, 6000);
    }

    const cleanupPortableBed = async () => {
        if (!placedPortableBedPos) return;
        const b = bot.blockAt?.(placedPortableBedPos);
        if (b?.name?.endsWith('_bed')) {
            try {
                await bot.dig?.(b);
                await pickupItems(bot, 'bed', 5);
            } catch { /* ignore */ }
        }
    };
    try {
        if (freeBed.position) {
            await bot.lookAt?.(freeBed.position.offset(0.5, 0.5, 0.5), true);
        }
        const sleepRes = await withTimeout(Promise.resolve(bot.sleep?.(freeBed)), 3000, () => '__TIMEOUT__');
        if (sleepRes === '__TIMEOUT__') {
            await cleanupPortableBed();
            return makeSkillResult({
                ok: false,
                code: SKILL_CODES.TIMEOUT,
                message: 'Не смог лечь в кровать (таймаут ожидания ответа сервера).',
            });
        }
    } catch (err) {
        await cleanupPortableBed();
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.FAILED,
            message: `Не смог лечь в кровать: ${err?.message || 'кровать занята или далеко'}.`,
        });
    }

    // Если хозяин проснулся раньше (в живой сессии), подписываемся на проверку при пробуждении и забор походной кровати
    if (placedPortableBedPos) {
        bot._horizonPortableBedPos = placedPortableBedPos;
        const onWake = async () => {
            const p = bot._horizonPortableBedPos;
            bot._horizonPortableBedPos = null;
            if (!p) return;
            const b = bot.blockAt?.(p);
            if (b?.name?.endsWith('_bed')) {
                try {
                    await bot.dig?.(b);
                    await pickupItems(bot, 'bed', 5);
                } catch {
                    // ignore
                }
            }
        };
        bot.once?.('wake', onWake);
    }

    return makeSkillResult({
        ok: true,
        code: SKILL_CODES.OK,
        portable: Boolean(placedPortableBedPos),
        message: placedPortableBedPos
            ? 'Поставил походную кровать и лёг спать (утром заберу с собой).'
            : 'Лёг спать на свободную кровать.',
    });
}

/**
 * Тушение огня ведром воды (строго запрещено в Незере и на редстоуне/факелах; через 350 мс собирает воду обратно).
 */
export async function extinguishFireWithBucket(bot, targetPos = null, opts = {}) {
    const dim = getDimensionName(bot);
    if (dim.includes('nether')) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.UNSAFE,
            message: 'В Незере нельзя разливать воду!',
        });
    }

    const bucket = (bot.inventory?.items?.() || []).find(i => i.name === 'water_bucket');
    if (!bucket) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'Нет ведра воды для тушения огня.',
        });
    }

    const pos = (targetPos || bot.entity?.position)?.floored?.();
    if (!pos) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Неизвестная позиция для тушения.' });
    }

    const atFeet = bot.blockAt?.(pos);
    if (atFeet?.name && NO_WATER_BLOCKS.has(atFeet.name)) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.UNSAFE,
            message: `Не разливаю воду поверх ${atFeet.name}, чтобы не смыть редстоун/факелы.`,
        });
    }

    const under = bot.blockAt?.(pos.offset(0, -1, 0));
    try {
        await bot.equip?.(bucket, 'hand');
        await bot.lookAt?.(pos.offset(0.5, 0.1, 0.5), true);
        if (typeof bot.activateItem === 'function') {
            bot.activateItem();
        } else if (under && typeof bot.placeBlock === 'function') {
            await bot.placeBlock(under, new Vec3(0, 1, 0));
        }
    } catch (err) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.FAILED,
            message: `Не удалось разлить воду: ${err?.message || 'ошибка'}.`,
        });
    }

    const placedWaterPos = pos.clone();
    const waitMs = Number(opts.pickupDelayMs ?? 350);
    await new Promise(r => setTimeout(r, waitMs));

    let pickedBack = false;
    try {
        const curBlk = bot.blockAt?.(placedWaterPos);
        const dist = bot.entity?.position?.distanceTo?.(placedWaterPos) ?? Infinity;
        if (curBlk?.name === 'water' && dist <= 4.5) {
            const emptyBucket = (bot.inventory?.items?.() || []).find(i => i.name === 'bucket');
            if (emptyBucket) {
                await bot.equip?.(emptyBucket, 'hand');
                await bot.lookAt?.(placedWaterPos.offset(0.5, 0.2, 0.5), true);
                if (typeof bot.activateItem === 'function') {
                    bot.activateItem();
                    pickedBack = true;
                }
            }
        }
    } catch {
        // ignore
    }

    return makeSkillResult({
        ok: true,
        code: SKILL_CODES.OK,
        pickedBack,
        message: pickedBack
            ? 'Потушил огонь водой и забрал воду обратно в ведро.'
            : 'Потушил огонь ведром воды.',
    });
}

/**
 * Переключение стелс-режима (крадущийся шаг без спринта и паркура).
 */
export function setStealthMode(bot, enabled) {
    if (!bot) return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, message: 'Бот не готов.' });
    const on = Boolean(enabled);
    bot._horizonStealthMode = on;
    if (on) {
        bot._horizonAllowSneak = true;
        bot.setControlState?.('sprint', false);
        if (!bot.vehicle) bot.setControlState?.('sneak', true);
        return makeSkillResult({
            ok: true,
            code: SKILL_CODES.OK,
            message: 'Режим стелс включён: иду на Shift, без спринта и паркура.',
        });
    }
    bot._horizonAllowSneak = false;
    bot.setControlState?.('sneak', false);
    return makeSkillResult({
        ok: true,
        code: SKILL_CODES.OK,
        message: 'Режим стелс выключен — перехожу на обычный шаг.',
    });
}

/**
 * Авто-включение стелса рядом со sculk_shrieker / sculk_sensor в Древнем городе.
 */
export function checkSculkStealthAuto(bot) {
    if (!bot?.entity?.position || bot._horizonStealthMode || bot._horizonStealthManualOff) return false;
    if (typeof bot.findBlock !== 'function') return false;
    const sculk = bot.findBlock({
        matching: (b) => b?.name === 'sculk_shrieker' || b?.name === 'sculk_sensor',
        maxDistance: 10,
    });
    if (sculk) {
        setStealthMode(bot, true);
        return true;
    }
    return false;
}

/**
 * Проверка наличия пиглинов рядом в Незере (<= 16 бл.).
 */
export function hasNearbyPiglin(bot, radius = 16) {
    if (!bot?.entity?.position) return false;
    const dim = getDimensionName(bot);
    if (!dim.includes('nether')) return false;
    for (const ent of Object.values(bot.entities || {})) {
        if (!ent?.position || ent === bot.entity) continue;
        if (ent.name === 'piglin' && bot.entity.position.distanceTo(ent.position) <= radius) {
            return true;
        }
    }
    return false;
}

/**
 * Этикет Незера: надеть 1 элемент золотой брони, если рядом пиглины.
 */
export async function ensureGoldArmorForPiglins(bot, radius = 16) {
    if (!hasNearbyPiglin(bot, radius)) return false;
    const slots = bot.inventory?.slots || [];
    for (const idx of [5, 6, 7, 8]) {
        if (slots[idx]?.name?.startsWith('golden_')) return true;
    }
    const items = bot.inventory?.items?.() || [];
    const slotMap = [
        ['golden_boots', 'feet'],
        ['golden_helmet', 'head'],
        ['golden_leggings', 'legs'],
        ['golden_chestplate', 'torso'],
    ];
    for (const [name, dest] of slotMap) {
        const piece = items.find(i => i.name === name);
        if (piece) {
            try {
                await bot.equip?.(piece, dest);
                return true;
            } catch {
                // ignore
            }
        }
    }
    return false;
}
