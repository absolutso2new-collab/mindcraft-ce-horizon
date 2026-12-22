// Память тупиков (EdgeBlacklist с TTL) и сторож стагнации (StagnationWatchdog) для навигации и копки:
// - фиксирует проблемные рёбра (x,y,z->nx,ny,nz) и клетки (nx,ny,nz) с TTL 45с и автоочисткой
// - интегрируется в mineflayer-pathfinder (Movements.exclusionAreasStep) и в 3D A* (baritone_miner.js)
// - отслеживает застой при ходьбе (8с: AABB < 2.2 бл. или >= 3 пинг-понг возвратов) и копке (12с: >= 4 dig при invDelta === 0)

export const DEFAULT_EDGE_TTL_MS = 45_000;
export const WALK_STAGNATION_WINDOW_MS = 8_000;
export const DIG_STAGNATION_WINDOW_MS = 12_000;

function cellCoords(pos) {
    if (!pos) return null;
    const x = Math.floor(Number(pos.x));
    const y = Math.floor(Number(pos.y));
    const z = Math.floor(Number(pos.z));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
    return [x, y, z];
}

export function cellKey(pos) {
    const c = cellCoords(pos);
    return c ? `${c[0]},${c[1]},${c[2]}` : '';
}

export function edgeKey(fromPos, toPos) {
    const a = cellKey(fromPos);
    const b = cellKey(toPos);
    if (!a || !b) return '';
    return `${a}->${b}`;
}

export class EdgeBlacklist {
    constructor(defaultTtlMs = DEFAULT_EDGE_TTL_MS) {
        this.defaultTtlMs = defaultTtlMs;
        this.edges = new Map(); // "x,y,z->nx,ny,nz" -> { reason, fails, penalty, expiresAt }
        this.cells = new Map(); // "nx,ny,nz" -> { reason, fails, penalty, expiresAt }
    }

    prune(now = Date.now()) {
        for (const [k, rec] of this.edges.entries()) {
            if (!rec || now >= rec.expiresAt) {
                this.edges.delete(k);
            }
        }
        for (const [k, rec] of this.cells.entries()) {
            if (!rec || now >= rec.expiresAt) {
                this.cells.delete(k);
            }
        }
    }

    recordFailure(fromPos, toPos, reason = 'stuck', now = Date.now(), ttlMs = this.defaultTtlMs) {
        this.prune(now);
        const expiresAt = now + Math.max(1000, Number(ttlMs) || this.defaultTtlMs);
        let maxFails = 0;

        const ek = fromPos && toPos ? edgeKey(fromPos, toPos) : '';
        if (ek) {
            const prev = this.edges.get(ek);
            const fails = (prev && now < prev.expiresAt ? prev.fails : 0) + 1;
            const penalty = fails >= 2 ? 120 : 40;
            this.edges.set(ek, { reason, fails, penalty, expiresAt });
            if (fails > maxFails) maxFails = fails;
        }

        const ck = cellKey(toPos || fromPos);
        if (ck) {
            const prev = this.cells.get(ck);
            const fails = (prev && now < prev.expiresAt ? prev.fails : 0) + 1;
            const penalty = fails >= 2 ? 120 : 35;
            this.cells.set(ck, { reason, fails, penalty, expiresAt });
            if (fails > maxFails) maxFails = fails;
        }

        return { edgeKey: ek, cellKey: ck, fails: maxFails, expiresAt };
    }

    getCellPenalty(pos, now = Date.now()) {
        this.prune(now);
        const ck = cellKey(pos);
        if (!ck) return 0;
        const rec = this.cells.get(ck);
        return rec && now < rec.expiresAt ? rec.penalty : 0;
    }

    getStepPenalty(fromPos, toPos, now = Date.now()) {
        this.prune(now);
        let penalty = 0;
        if (fromPos && toPos) {
            const ek = edgeKey(fromPos, toPos);
            const eRec = ek ? this.edges.get(ek) : null;
            if (eRec && now < eRec.expiresAt) {
                penalty = Math.max(penalty, eRec.penalty);
            }
        }
        if (toPos) {
            const ck = cellKey(toPos);
            const cRec = ck ? this.cells.get(ck) : null;
            if (cRec && now < cRec.expiresAt) {
                penalty = Math.max(penalty, cRec.penalty);
            }
        }
        return penalty;
    }

    isBlocked(fromPos, toPos, now = Date.now()) {
        return this.getStepPenalty(fromPos, toPos, now) >= 100;
    }

    clear() {
        this.edges.clear();
        this.cells.clear();
    }

    get size() {
        this.prune(Date.now());
        return this.edges.size + this.cells.size;
    }
}

export function getEdgeBlacklist(bot) {
    if (!bot) return new EdgeBlacklist();
    if (!(bot._horizonEdgeBlacklist instanceof EdgeBlacklist)) {
        bot._horizonEdgeBlacklist = new EdgeBlacklist();
    }
    return bot._horizonEdgeBlacklist;
}

/**
 * Watchdog для обнаружения зацикливания ходьбы (8с) и холостой копки (12с).
 */
export class StagnationWatchdog {
    constructor(opts = {}) {
        this.walkWindowMs = opts.walkWindowMs ?? WALK_STAGNATION_WINDOW_MS;
        this.walkMinSpanMs = opts.walkMinSpanMs ?? Math.max(1000, this.walkWindowMs - 600);
        this.walkBoxLimit = opts.walkBoxLimit ?? 2.2;
        this.pingPongLimit = opts.pingPongLimit ?? 3;
        this.digWindowMs = opts.digWindowMs ?? DIG_STAGNATION_WINDOW_MS;
        this.digAttemptsLimit = opts.digAttemptsLimit ?? 4;

        this.moveSamples = []; // { x, y, z, key, ts }
        this.digSamples = [];  // { blockKey, invCount, ts }
        this.lastWalkTriggerAt = 0;
        this.lastDigTriggerAt = 0;
    }

    resetWalk() {
        this.moveSamples = [];
    }

    resetDig() {
        this.digSamples = [];
    }

    reset() {
        this.resetWalk();
        this.resetDig();
    }

    observeMove(pos, targetPos = null, opts = {}) {
        if (!pos) return { stagnant: false };
        const now = opts.now ?? Date.now();
        const key = cellKey(pos);
        const x = Number(pos.x);
        const y = Number(pos.y);
        const z = Number(pos.z);
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return { stagnant: false };

        this.moveSamples.push({ x, y, z, key, ts: now });
        const cutoff = now - this.walkWindowMs;
        while (this.moveSamples.length > 0 && this.moveSamples[0].ts < cutoff) {
            this.moveSamples.shift();
        }

        if (this.moveSamples.length < 3) return { stagnant: false };
        const span = now - this.moveSamples[0].ts;
        if (span < this.walkMinSpanMs) return { stagnant: false };
        if (now - this.lastWalkTriggerAt < 2500) return { stagnant: false };

        let minX = Infinity, maxX = -Infinity;
        let minY = Infinity, maxY = -Infinity;
        let minZ = Infinity, maxZ = -Infinity;
        const cellSeq = [];
        for (const s of this.moveSamples) {
            if (s.x < minX) minX = s.x;
            if (s.x > maxX) maxX = s.x;
            if (s.y < minY) minY = s.y;
            if (s.y > maxY) maxY = s.y;
            if (s.z < minZ) minZ = s.z;
            if (s.z > maxZ) maxZ = s.z;
            if (cellSeq.length === 0 || cellSeq[cellSeq.length - 1] !== s.key) {
                cellSeq.push(s.key);
            }
        }

        const dx = maxX - minX;
        const dy = maxY - minY;
        const dz = maxZ - minZ;
        const horizSpan = Math.hypot(dx, dz);
        const smallAabb = horizSpan < this.walkBoxLimit && dy < this.walkBoxLimit;

        // Подсчёт возвратов между двумя клетками (A -> B -> A -> B...)
        let pingPong = 0;
        for (let i = 2; i < cellSeq.length; i++) {
            if (cellSeq[i] === cellSeq[i - 2] && cellSeq[i] !== cellSeq[i - 1]) {
                pingPong++;
            }
        }
        const isPingPong = pingPong >= this.pingPongLimit;

        if (!smallAabb && !isPingPong) {
            return { stagnant: false };
        }

        this.lastWalkTriggerAt = now;
        const reason = isPingPong ? 'ping_pong' : 'small_aabb';
        const bot = opts.bot;
        if (bot) {
            const bl = getEdgeBlacklist(bot);
            const fromCell = this.moveSamples[this.moveSamples.length - 1];
            const prevCell = cellSeq.length >= 2 ? cellSeq[cellSeq.length - 2] : null;
            let destPos = targetPos;
            if (!destPos && prevCell && isPingPong) {
                const [px, py, pz] = prevCell.split(',').map(Number);
                destPos = { x: px, y: py, z: pz };
            }
            if (destPos) {
                const fromParts = (fromCell && typeof fromCell === 'object' && Number.isFinite(fromCell.x))
                    ? [Math.floor(fromCell.x), Math.floor(fromCell.y), Math.floor(fromCell.z)]
                    : String(fromCell?.key || fromCell).split(',').map(Number);
                const distToDest = (fromParts.length === 3 && Number.isFinite(fromParts[0]))
                    ? Math.hypot(destPos.x - fromParts[0], destPos.y - fromParts[1], destPos.z - fromParts[2])
                    : 0;
                if (distToDest > 2.2 && fromParts.length === 3) {
                    const stepX = fromParts[0] + Math.sign(Math.round(destPos.x - fromParts[0]));
                    const stepZ = fromParts[2] + Math.sign(Math.round(destPos.z - fromParts[2]));
                    bl.recordFailure(fromCell, { x: stepX, y: fromParts[1], z: stepZ }, reason, now);
                } else {
                    bl.recordFailure(fromCell, destPos, reason, now);
                }
            } else {
                bl.recordFailure(null, fromCell, reason, now);
            }
        }

        // Оставляем только последний сэмпл, чтобы окно набиралось заново после реакции
        this.moveSamples = [this.moveSamples[this.moveSamples.length - 1]];
        bot?._horizonDecisionLogger?.log?.('STUCK', {
            mode: 'walk',
            reason,
            pos: { x: Math.round(bot.entity?.position?.x ?? 0), y: Math.round(bot.entity?.position?.y ?? 0), z: Math.round(bot.entity?.position?.z ?? 0) },
            pingPong,
        });
        return {
            stagnant: true,
            mode: 'walk',
            reason,
            box: { dx, dy, dz, horizSpan },
            pingPong,
            action: 'switch_sector',
        };
    }

    observeDig({ blockPos = null, invCount = 0, now = Date.now(), bot = null } = {}) {
        const countNum = Number(invCount) || 0;
        const bKey = cellKey(blockPos);
        this.digSamples.push({ blockKey: bKey, blockPos, invCount: countNum, ts: now });

        const cutoff = now - this.digWindowMs;
        while (this.digSamples.length > 0 && this.digSamples[0].ts < cutoff) {
            this.digSamples.shift();
        }

        if (this.digSamples.length < this.digAttemptsLimit) {
            return { stagnant: false, digAttempts: this.digSamples.length, invDelta: 0 };
        }
        if (now - this.lastDigTriggerAt < 2500) {
            return { stagnant: false, digAttempts: this.digSamples.length, invDelta: 0 };
        }

        const baseline = this.digSamples[0].invCount;
        const invDelta = countNum - baseline;
        if (invDelta > 0) {
            return { stagnant: false, digAttempts: this.digSamples.length, invDelta };
        }

        this.lastDigTriggerAt = now;
        if (bot && blockPos) {
            const bl = getEdgeBlacklist(bot);
            bl.recordFailure(bot.entity?.position || null, blockPos, 'zero_inv_delta', now);
        }

        const attempts = this.digSamples.length;
        this.digSamples = [];
        bot?._horizonDecisionLogger?.log?.('STUCK', {
            mode: 'dig',
            reason: 'zero_inv_delta',
            pos: blockPos ? { x: Math.round(blockPos.x), y: Math.round(blockPos.y), z: Math.round(blockPos.z) } : null,
            attempts,
        });
        return {
            stagnant: true,
            mode: 'dig',
            reason: 'zero_inv_delta',
            digAttempts: attempts,
            invDelta: 0,
            action: 'switch_face_or_sector',
        };
    }
}
