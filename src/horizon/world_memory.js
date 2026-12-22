// Долговременная семантическая карта мира (WorldMemory) с изоляцией миров (WorldFingerprint):
// - хранит индексы сундуков/бочек ("dim:x,y,z"), станций, опасных зон, точек дома/базы и UCB-бандит секторов
// - разделяет память разных миров по WorldFingerprint -> ./bots/<safeBotName>/worlds/world_<safeWorldId>.json
// - синхронизирует agent.memory_bank (дом, база) с активным миром
// - поддерживает режим inMemoryOnly для unit-тестов (никогда не пишет на диск)

import fs from 'node:fs';
import path from 'node:path';
import Vec3 from 'vec3';
import { matchesFamily, getDropCandidatesForBlock, ruLabel } from './mc_ru_dict.js';
import { safeFileSegment } from './skill_result.js';

export { safeFileSegment };

export const WORLD_MEMORY_VERSION = 2;
export const DEFAULT_SAVE_DEBOUNCE_MS = 20_000;

export const SECTOR_NAMES = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
export const SECTOR_VECTORS = Array.from({ length: 8 }, (_, idx) => {
    const a = (idx * Math.PI) / 4;
    return [Math.cos(a), Math.sin(a)];
});

function resolveSafeWorldMemoryPath(filePath, botName = null) {
    if (botName && !filePath) {
        return `./bots/${safeFileSegment(botName)}/horizon_world_memory.json`;
    }
    if (!filePath) return null;
    const raw = String(filePath);
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw)) {
        const seg = safeFileSegment(path.basename(path.dirname(raw)), 'HorizonBot');
        return `./bots/${seg}/horizon_world_memory.json`;
    }
    return raw;
}

function createEmptyWorldData(worldId = 'default', label = null) {
    return {
        version: WORLD_MEMORY_VERSION,
        worldId,
        label,
        containers: {},
        stations: {},
        hazards: [],
        playerProfiles: {},
        places: {},
        sectorBandits: {},
        updatedAt: Date.now(),
    };
}

function normalizeHashedSeed(raw) {
    if (raw == null) return '';
    if (typeof raw === 'bigint') {
        return raw === 0n ? '' : raw.toString();
    }
    if (Array.isArray(raw) && raw.length === 2) {
        if (Number(raw[0]) === 0 && Number(raw[1]) === 0) return '';
        return `${raw[0]}_${raw[1]}`;
    }
    const str = String(raw).trim();
    return str === '0' ? '' : str;
}

function fnv1a32(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

/**
 * Вычисляет детерминированный отпечаток мира (WorldFingerprint) из hashedSeed (login/respawn)
 * или из координат спавна + быстрого FNV-1a хэша 16 опорных блоков вокруг спавна.
 */
export function computeWorldFingerprint(bot, opts = {}) {
    const hashedSeed = normalizeHashedSeed(bot?._horizonHashedSeed);
    const dim = getDimensionName(bot);
    const sp = bot?.spawnPoint || bot?.entity?.position || { x: 0, y: 64, z: 0 };
    const sx = Math.floor(Number(sp.x ?? 0));
    const sy = Math.floor(Number(sp.y ?? 64));
    const sz = Math.floor(Number(sp.z ?? 0));
    const spawnKey = `${sx}_${sy}_${sz}`;
    const cacheKey = `${dim}|${hashedSeed}|${spawnKey}`;

    if (!opts.force && bot?._cachedWorldFingerprint && bot._cachedWorldFingerprint._cacheKey === cacheKey && !bot._cachedWorldFingerprint._pendingWorld) {
        return bot._cachedWorldFingerprint;
    }

    if (hashedSeed) {
        const safeSeed = safeFileSegment(hashedSeed, 'seed');
        const res = {
            worldId: `seed_${safeSeed}`,
            hashedSeed,
            spawnKey,
            terrainSignature: null,
            _cacheKey: cacheKey,
        };
        if (bot) bot._cachedWorldFingerprint = res;
        return res;
    }

    const parts = [];
    const worldReady = Boolean(bot?.world?.getBlock) || !bot?._client;
    let nonVoidCount = 0;
    if (worldReady && typeof bot?.blockAt === 'function') {
        const probe = new Vec3(0, 0, 0);
        const offsets = [-4, -1, 1, 4];
        for (const dx of offsets) {
            for (const dz of offsets) {
                let topName = 'void';
                for (let dy = 4; dy >= -6; dy--) {
                    probe.x = sx + dx;
                    probe.y = sy + dy;
                    probe.z = sz + dz;
                    let blk = null;
                    try {
                        blk = bot.blockAt(probe);
                    } catch {
                        blk = null;
                    }
                    if (blk?.name && blk.name !== 'air' && blk.name !== 'cave_air' && blk.name !== 'void_air') {
                        topName = blk.name;
                        nonVoidCount++;
                        break;
                    }
                }
                parts.push(`${dx},${dz}:${topName}`);
            }
        }
    }
    const terrainSignature = fnv1a32(`${spawnKey}|${parts.join(';')}`);
    const res = {
        worldId: `sig_${terrainSignature}_${sx}_${sz}`,
        hashedSeed: '',
        spawnKey,
        terrainSignature,
        _pendingWorld: !worldReady || (Boolean(bot?._client) && nonVoidCount === 0),
        _cacheKey: cacheKey,
    };
    if (bot) bot._cachedWorldFingerprint = res;
    return res;
}

/**
 * Подписывается на login/respawn пакеты клиента, чтобы сохранять hashedSeed мира для WorldFingerprint.
 */
export function attachWorldFingerprintListeners(bot, onWorldPacket = null) {
    if (!bot?._client?.on || bot._horizonSeedBound) return;
    bot._horizonSeedBound = true;
    const handlePacket = (pkt) => {
        try {
            const seed = normalizeHashedSeed(pkt?.hashedSeed ?? pkt?.dimension?.hashedSeed);
            if (seed) {
                bot._horizonHashedSeed = seed;
            }
            bot._cachedWorldFingerprint = null;
            onWorldPacket?.(bot, pkt);
        } catch (err) {
            console.warn('[Horizon] WorldFingerprint packet error:', err?.message || err);
        }
    };
    bot._client.on('login', handlePacket);
    bot._client.on('respawn', handlePacket);
}

export function getDimensionName(bot) {
    return String(bot?.game?.dimension || 'overworld').replace(/^minecraft:/, '');
}

export function containerKey(dimension, pos) {
    const dim = String(dimension || 'overworld').replace(/^minecraft:/, '');
    const x = Math.floor(Number(pos?.x ?? 0));
    const y = Math.floor(Number(pos?.y ?? 0));
    const z = Math.floor(Number(pos?.z ?? 0));
    return `${dim}:${x},${y},${z}`;
}

export function isStorageBlock(blk) {
    const name = String(blk?.name || '');
    return name === 'chest' || name === 'trapped_chest' || name === 'barrel' || name === 'ender_chest';
}

export function isStationBlock(name) {
    const clean = String(name || '');
    return clean === 'crafting_table' || clean === 'furnace' || clean === 'blast_furnace' ||
        clean === 'smoker' || clean.endsWith('_bed');
}

export class WorldMemory {
    constructor(opts = {}) {
        const resolvedPath = resolveSafeWorldMemoryPath(opts.filePath || null, opts.botName || null);
        this.filePath = resolvedPath;
        this.baseDir = opts.botName
            ? `./bots/${safeFileSegment(opts.botName)}`
            : (resolvedPath ? path.dirname(resolvedPath) : null);
        this.inMemoryOnly = Boolean(opts.inMemoryOnly ?? !resolvedPath);
        this.debounceMs = opts.debounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS;
        this._saveTimer = null;
        this._saving = false;
        this._writeChain = Promise.resolve();
        this.activeWorldId = safeFileSegment(opts.worldId || 'default', 'default');
        this.worlds = new Map();
        this.data = createEmptyWorldData(this.activeWorldId, opts.label || null);
        this.worlds.set(this.activeWorldId, this.data);
    }

    _parseLoadedPayload(parsed, worldId = this.activeWorldId) {
        if (!parsed || typeof parsed !== 'object') return createEmptyWorldData(worldId);
        return {
            version: WORLD_MEMORY_VERSION,
            worldId: parsed.worldId || worldId,
            label: parsed.label || null,
            containers: parsed.containers && typeof parsed.containers === 'object' ? parsed.containers : {},
            stations: parsed.stations && typeof parsed.stations === 'object' ? parsed.stations : {},
            hazards: Array.isArray(parsed.hazards) ? parsed.hazards : [],
            playerProfiles: parsed.playerProfiles && typeof parsed.playerProfiles === 'object' ? parsed.playerProfiles : {},
            places: parsed.places && typeof parsed.places === 'object' ? parsed.places : {},
            sectorBandits: parsed.sectorBandits && typeof parsed.sectorBandits === 'object' ? parsed.sectorBandits : {},
            updatedAt: parsed.updatedAt || Date.now(),
        };
    }

    loadSync() {
        if (this.inMemoryOnly || !this.filePath) return false;
        try {
            if (!fs.existsSync(this.filePath)) return false;
            const raw = fs.readFileSync(this.filePath, 'utf8');
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                this.data = this._parseLoadedPayload(parsed, this.activeWorldId);
                this.worlds.set(this.activeWorldId, this.data);
                return true;
            }
        } catch {
            // ignore corrupted or missing memory file
        }
        return false;
    }

    /**
     * Переключает память мира на лету (изолируя сундуки, точки дома/базы и UCB-сектора между мирами).
     */
    bindToWorld(worldId, meta = {}, memoryBank = null) {
        const safeId = safeFileSegment(worldId || 'default', 'default');
        const prevId = this.activeWorldId;
        const switched = prevId !== safeId;

        if (this.data && prevId) {
            this.worlds.set(prevId, this.data);
            if (switched && !this.inMemoryOnly && this.filePath) {
                this.flushSave().catch(() => {});
            }
        }

        this.activeWorldId = safeId;
        if (!this.inMemoryOnly && this.baseDir) {
            this.filePath = path.join(this.baseDir, 'worlds', `world_${safeId}.json`);
        }

        let isNew = false;
        if (this.worlds.has(safeId)) {
            this.data = this.worlds.get(safeId);
        } else {
            this.data = createEmptyWorldData(safeId, meta.label || null);
            const loaded = this.loadSync();
            isNew = !loaded;
            this.worlds.set(safeId, this.data);
        }

        if (meta.label && !this.data.label) {
            this.data.label = String(meta.label).slice(0, 48);
        }
        this.data.worldId = safeId;
        this.data.updatedAt = Date.now();

        if (memoryBank) {
            this.syncPlacesToMemoryBank(memoryBank);
        }

        return { worldId: safeId, prevWorldId: prevId, switched, isNew };
    }

    syncPlacesToMemoryBank(memoryBank) {
        if (!memoryBank?.loadJson) return;
        memoryBank.loadJson({ ...(this.data.places || {}) });
    }

    syncPlacesFromMemoryBank(memoryBank) {
        if (!memoryBank?.getJson) return;
        const json = memoryBank.getJson() || {};
        this.data.places = { ...json };
        this.data.updatedAt = Date.now();
        this.scheduleSave();
    }

    renameCurrentWorld(label) {
        const clean = String(label || '').trim().slice(0, 48);
        if (!clean) return false;
        this.data.label = clean;
        this.data.updatedAt = Date.now();
        this.scheduleSave();
        return clean;
    }

    listKnownWorlds() {
        const map = new Map();
        for (const [id, d] of this.worlds.entries()) {
            map.set(id, {
                worldId: id,
                label: d?.label || null,
                containersCount: Object.keys(d?.containers || {}).length,
                placesCount: Object.keys(d?.places || {}).length,
                active: id === this.activeWorldId,
            });
        }
        if (!this.inMemoryOnly && this.baseDir) {
            const worldsDir = path.join(this.baseDir, 'worlds');
            try {
                if (fs.existsSync(worldsDir)) {
                    for (const f of fs.readdirSync(worldsDir)) {
                        const m = f.match(/^world_([a-zA-Z0-9_-]+)\.json$/);
                        if (m && !map.has(m[1])) {
                            map.set(m[1], {
                                worldId: m[1],
                                label: null,
                                containersCount: 0,
                                placesCount: 0,
                                active: m[1] === this.activeWorldId,
                            });
                        }
                    }
                }
            } catch {
                // ignore fs scan errors
            }
        }
        return [...map.values()];
    }

    scheduleSave() {
        if (this.inMemoryOnly || !this.filePath) return;
        if (this._saveTimer) return;
        this._saveTimer = setTimeout(() => {
            this._saveTimer = null;
            this.flushSave().catch(() => {});
        }, this.debounceMs);
        this._saveTimer.unref?.();
    }

    async flushSave() {
        if (this._saveTimer) {
            clearTimeout(this._saveTimer);
            this._saveTimer = null;
        }
        if (this.inMemoryOnly || !this.filePath) return false;
        const targetPath = this.filePath;
        const payload = JSON.stringify(this.data, null, 2);
        const doWrite = async () => {
            this._saving = true;
            try {
                const dir = path.dirname(targetPath);
                await fs.promises.mkdir(dir, { recursive: true });
                const tmpPath = `${targetPath}.tmp`;
                await fs.promises.writeFile(tmpPath, payload, 'utf8');
                await fs.promises.rename(tmpPath, targetPath);
                return true;
            } catch {
                return false;
            } finally {
                this._saving = false;
            }
        };
        const next = this._writeChain.then(doWrite, doWrite);
        this._writeChain = next.catch(() => false);
        return next;
    }

    flushSaveSync() {
        if (this._saveTimer) {
            clearTimeout(this._saveTimer);
            this._saveTimer = null;
        }
        if (this.inMemoryOnly || !this.filePath) return false;
        try {
            fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
            const tmpPath = `${this.filePath}.tmp`;
            fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
            fs.renameSync(tmpPath, this.filePath);
            return true;
        } catch {
            return false;
        }
    }

    _evictOldestMapEntries(obj, maxEntries) {
        if (!obj || typeof obj !== 'object') return;
        const keys = Object.keys(obj);
        if (keys.length <= maxEntries) return;
        keys.sort((a, b) => (obj[a]?.updatedAt || 0) - (obj[b]?.updatedAt || 0));
        const toRemove = keys.length - maxEntries;
        for (let i = 0; i < toRemove; i++) {
            delete obj[keys[i]];
        }
    }

    clear() {
        this.data = createEmptyWorldData(this.activeWorldId, null);
        this.worlds.set(this.activeWorldId, this.data);
    }

    updateSectorBandit(sectorIdx, collected = 0, minutes = 1, hpLost = 0) {
        const idx = ((Math.round(Number(sectorIdx) || 0) % 8) + 8) % 8;
        if (!this.data.sectorBandits || typeof this.data.sectorBandits !== 'object') {
            this.data.sectorBandits = {};
        }
        const key = String(idx);
        const prev = this.data.sectorBandits[key] || { pulls: 0, meanReward: 0, lastAt: 0 };
        const reward = (Number(collected) || 0) / Math.max(0.25, Number(minutes) || 0.25) - (Number(hpLost) || 0) * 1.5;
        const pulls = (prev.pulls || 0) + 1;
        const meanReward = prev.pulls > 0
            ? (prev.meanReward * 0.65 + reward * 0.35)
            : reward;
        this.data.sectorBandits[key] = {
            pulls,
            meanReward,
            lastReward: reward,
            lastAt: Date.now(),
        };
        this.scheduleSave();
        return this.data.sectorBandits[key];
    }

    pickBestSectorUCB(defaultIdx = 0) {
        const bandits = this.data.sectorBandits || {};
        let totalPulls = 0;
        for (let i = 0; i < 8; i++) {
            totalPulls += bandits[String(i)]?.pulls || 0;
        }
        if (totalPulls === 0) {
            return ((defaultIdx % 8) + 8) % 8;
        }
        let bestIdx = ((defaultIdx % 8) + 8) % 8;
        let bestScore = -Infinity;
        for (let i = 0; i < 8; i++) {
            const rec = bandits[String(i)] || { pulls: 0, meanReward: 0 };
            const pulls = rec.pulls || 0;
            const ucb = (rec.meanReward || 0) + 1.2 * Math.sqrt(Math.log(totalPulls + 1) / (pulls + 1));
            if (ucb > bestScore) {
                bestScore = ucb;
                bestIdx = i;
            }
        }
        return bestIdx;
    }

    indexContainer(bot, pos, chestType = 'chest', containerItems = []) {
        if (!pos || pos.x == null || pos.z == null) return null;
        const dimension = getDimensionName(bot);
        const key = containerKey(dimension, pos);
        const items = {};
        for (const stack of containerItems || []) {
            if (!stack?.name) continue;
            const count = Number(stack.count) || 0;
            if (count <= 0) continue;
            items[stack.name] = (items[stack.name] || 0) + count;
        }
        const record = {
            pos: {
                x: Math.floor(Number(pos.x)),
                y: Math.floor(Number(pos.y ?? 64)),
                z: Math.floor(Number(pos.z)),
            },
            dimension,
            type: chestType || 'chest',
            items,
            updatedAt: Date.now(),
        };
        this.data.containers[key] = record;
        this._evictOldestMapEntries(this.data.containers, 250);
        this.scheduleSave();
        return record;
    }

    invalidateContainer(bot, pos) {
        if (!pos) return false;
        const dimension = getDimensionName(bot);
        const key = containerKey(dimension, pos);
        if (key in this.data.containers) {
            delete this.data.containers[key];
            this.scheduleSave();
            return true;
        }
        return false;
    }

    recordStation(bot, pos, type) {
        if (!pos || !type) return null;
        const dimension = getDimensionName(bot);
        const key = containerKey(dimension, pos);
        const rec = {
            pos: {
                x: Math.floor(Number(pos.x)),
                y: Math.floor(Number(pos.y ?? 64)),
                z: Math.floor(Number(pos.z)),
            },
            dimension,
            type,
            updatedAt: Date.now(),
        };
        this.data.stations[key] = rec;
        this._evictOldestMapEntries(this.data.stations, 120);
        this.scheduleSave();
        return rec;
    }

    recordHazard(botOrPos, posOrDim = null, kind = 'lava') {
        let pos = posOrDim;
        let dimSource = botOrPos;
        if (botOrPos && botOrPos.x != null && botOrPos.z != null) {
            pos = botOrPos;
            dimSource = typeof posOrDim === 'string' ? { game: { dimension: posOrDim } } : null;
        }
        if (!pos || pos.x == null || pos.z == null) return;
        const dimension = getDimensionName(dimSource);
        const p = {
            x: Math.floor(Number(pos.x)),
            y: Math.floor(Number(pos.y ?? 64)),
            z: Math.floor(Number(pos.z)),
            dimension,
            kind,
            updatedAt: Date.now(),
        };
        const exists = this.data.hazards.some(
            h => h.dimension === dimension && Math.hypot(h.x - p.x, h.y - p.y, h.z - p.z) <= 2
        );
        if (!exists) {
            this.data.hazards.push(p);
            while (this.data.hazards.length > 100) this.data.hazards.shift();
            this.scheduleSave();
        }
    }

    findNearestKnownContainers(dimension = 'overworld', botPos = null, maxRadius = 96) {
        const dim = String(dimension || 'overworld').replace(/^minecraft:/, '');
        const list = [];
        for (const rec of Object.values(this.data.containers)) {
            if (!rec || rec.dimension !== dim) continue;
            const dist = botPos
                ? Math.hypot(rec.pos.x - botPos.x, rec.pos.y - botPos.y, rec.pos.z - botPos.z)
                : 0;
            if (botPos && dist > maxRadius) continue;
            list.push({ ...rec, dist });
        }
        list.sort((a, b) => a.dist - b.dist);
        return list;
    }

    findContainersWithItem(itemOrCategory, dimension = 'overworld', botPos = null, maxRadius = 96) {
        const dim = String(dimension || 'overworld').replace(/^minecraft:/, '');
        const candidates = getDropCandidatesForBlock(itemOrCategory);
        const matches = [];
        for (const rec of Object.values(this.data.containers)) {
            if (!rec || rec.dimension !== dim || !rec.items) continue;
            const dist = botPos
                ? Math.hypot(rec.pos.x - botPos.x, rec.pos.y - botPos.y, rec.pos.z - botPos.z)
                : 0;
            if (botPos && dist > maxRadius) continue;

            let total = 0;
            const matchedItems = {};
            for (const [itemName, cnt] of Object.entries(rec.items)) {
                if (cnt <= 0) continue;
                if (itemName === itemOrCategory || candidates.includes(itemName) || matchesFamily(itemOrCategory, itemName)) {
                    total += cnt;
                    matchedItems[itemName] = cnt;
                }
            }
            if (total > 0) {
                matches.push({ ...rec, total, matchedItems, dist });
            }
        }
        matches.sort((a, b) => a.dist - b.dist || b.total - a.total);
        return matches;
    }

    describeItemLocations(itemOrCategory, dimension = 'overworld', botPos = null) {
        const containers = Object.values(this.data.containers).filter(
            c => c && c.dimension === String(dimension || 'overworld').replace(/^minecraft:/, '')
        );
        if (containers.length === 0) {
            return 'В памяти пока нет просмотренных сундуков. Отправь меня к сундуку (например, «разгрузись» или «забери всё из сундука»).';
        }
        if (!itemOrCategory) {
            const lines = containers.slice(0, 6).map(c => {
                const top = Object.entries(c.items || {})
                    .sort((a, b) => b[1] - a[1])
                    .slice(0, 4)
                    .map(([n, cnt]) => `${ruLabel(n)}:${cnt}`)
                    .join(', ');
                return `[${c.pos.x}, ${c.pos.y}, ${c.pos.z}]: ${top || 'пусто'}`;
            });
            return `Известные сундуки (${containers.length}): ${lines.join(' | ')}`;
        }

        const found = this.findContainersWithItem(itemOrCategory, dimension, botPos, 512);
        if (found.length === 0) {
            return `В известных сундуках (${containers.length} шт.) нет: ${ruLabel(itemOrCategory)}.`;
        }
        const desc = found.slice(0, 4).map(f => {
            const distNote = botPos ? `, ${Math.round(f.dist)}м` : '';
            return `[${f.pos.x}, ${f.pos.y}, ${f.pos.z}] — ${f.total} шт.${distNote}`;
        }).join('; ');
        return `${ruLabel(itemOrCategory)} лежит в сундуках: ${desc}.`;
    }
}

export function getWorldMemory(agentOrBot, opts = {}) {
    if (!agentOrBot) return new WorldMemory({ inMemoryOnly: true, ...opts });
    if (agentOrBot._horizonWorldMemory instanceof WorldMemory) {
        if (agentOrBot.bot && !agentOrBot.bot._horizonWorldMemory) {
            agentOrBot.bot._horizonWorldMemory = agentOrBot._horizonWorldMemory;
        }
        return agentOrBot._horizonWorldMemory;
    }
    if (agentOrBot.bot?._horizonWorldMemory instanceof WorldMemory) {
        agentOrBot._horizonWorldMemory = agentOrBot.bot._horizonWorldMemory;
        return agentOrBot._horizonWorldMemory;
    }
    const wm = new WorldMemory({
        inMemoryOnly: opts.inMemoryOnly ?? (!opts.filePath && !opts.botName),
        ...opts,
    });
    agentOrBot._horizonWorldMemory = wm;
    if (agentOrBot.bot) {
        agentOrBot.bot._horizonWorldMemory = wm;
    }
    return wm;
}
