// Детерминированный 3D Mock-World полигон для E2E-симуляций физики, копки, сундуков и боя в тестах Horizon

import { EventEmitter } from 'node:events';
import Vec3 from 'vec3';
import { getDropCandidatesForBlock } from './mc_ru_dict.js';

const DEFAULT_BLOCK_NAMES = [
    'air', 'cave_air', 'void_air', 'stone', 'cobblestone', 'deepslate', 'cobbled_deepslate',
    'dirt', 'grass_block', 'netherrack', 'bedrock', 'oak_log', 'birch_log', 'poplar_log',
    'coal_ore', 'deepslate_coal_ore', 'iron_ore', 'deepslate_iron_ore',
    'diamond_ore', 'deepslate_diamond_ore', 'gold_ore', 'ancient_debris',
    'water', 'flowing_water', 'lava', 'flowing_lava',
    'crafting_table', 'furnace', 'chest', 'barrel', 'trapped_chest', 'torch',
];

const DEFAULT_ITEM_NAMES = [
    'cobblestone', 'cobbled_deepslate', 'netherrack', 'coal', 'coal_block',
    'raw_iron', 'iron_ingot', 'iron_block', 'raw_iron_block',
    'diamond', 'diamond_block', 'oak_log', 'poplar_log', 'oak_planks', 'stick',
    'wooden_pickaxe', 'stone_pickaxe', 'copper_pickaxe', 'iron_pickaxe', 'diamond_pickaxe',
    'iron_sword', 'diamond_sword', 'shield', 'cooked_beef', 'bread', 'crafting_table',
];

export class MockVoxelWorld {
    constructor(opts = {}) {
        this.blocks = new Map();
        this.entities = {};
        this.containers = new Map();
        this.players = {};
        this.defaultFloorY = opts.defaultFloorY ?? -100;
        this.defaultFloorBlock = opts.defaultFloorBlock ?? 'stone';
        this.autoPickupDrops = opts.autoPickupDrops ?? true;
        this.dimension = opts.dimension ?? 'overworld';

        this.registry = {
            blocksByName: Object.fromEntries(DEFAULT_BLOCK_NAMES.map((n, idx) => [n, { id: idx, name: n }])),
            itemsByName: Object.fromEntries(DEFAULT_ITEM_NAMES.map((n, idx) => [n, { id: 1000 + idx, name: n }])),
        };
    }

    _k(x, y, z) {
        return `${Math.floor(x)},${Math.floor(y)},${Math.floor(z)}`;
    }

    setBlock(x, y, z, name = 'stone') {
        const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
        const k = this._k(fx, fy, fz);
        if (!name || name === 'air' || name === 'cave_air') {
            this.blocks.delete(k);
        } else {
            this.blocks.set(k, name);
        }
    }

    fillBox(x1, y1, z1, x2, y2, z2, name) {
        for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) {
            for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) {
                for (let z = Math.min(z1, z2); z <= Math.max(z1, z2); z++) {
                    this.setBlock(x, y, z, name);
                }
            }
        }
    }

    getBlock(pos) {
        const fx = Math.floor(pos.x), fy = Math.floor(pos.y), fz = Math.floor(pos.z);
        const name = this.blocks.get(this._k(fx, fy, fz))
            || (fy <= this.defaultFloorY ? this.defaultFloorBlock : 'air');
        const id = this.registry.blocksByName[name]?.id ?? (name === 'air' ? 0 : 1);
        const isFluidOrAir = name === 'air' || name === 'cave_air' || name === 'lava' || name === 'flowing_lava' || name === 'water' || name === 'flowing_water';
        return {
            name,
            type: id,
            position: new Vec3(fx, fy, fz),
            boundingBox: isFluidOrAir ? 'empty' : 'block',
        };
    }

    setChest(x, y, z, items = []) {
        const fx = Math.floor(x), fy = Math.floor(y), fz = Math.floor(z);
        this.setBlock(fx, fy, fz, 'chest');
        this.containers.set(this._k(fx, fy, fz), items.map(it => ({ ...it })));
    }

    spawnEntity(spec = {}) {
        const id = spec.id ?? (Object.keys(this.entities).length + 10);
        const ent = {
            id,
            name: spec.name || 'zombie',
            type: spec.type || 'hostile',
            position: spec.position ? new Vec3(spec.position.x, spec.position.y, spec.position.z) : new Vec3(0, 64, 0),
            velocity: spec.velocity ? new Vec3(spec.velocity.x, spec.velocity.y, spec.velocity.z) : new Vec3(0, 0, 0),
            health: spec.health ?? 20,
            height: spec.height ?? 1.8,
            metadata: spec.metadata || {},
            heldItem: spec.heldItem || null,
            isValid: true,
        };
        this.entities[id] = ent;
        return ent;
    }

    addPlayer(username, position, health = 20) {
        const ent = this.spawnEntity({
            name: 'player',
            type: 'player',
            position,
            health,
        });
        ent.username = username;
        this.players[username] = { username, entity: ent };
        return ent;
    }

    createBot(opts = {}) {
        const world = this;
        const emitter = new EventEmitter();
        const invItems = (opts.inventory || []).map(it => ({
            ...it,
            type: it.type ?? world.registry.itemsByName[it.name]?.id ?? world.registry.blocksByName[it.name]?.id ?? 999,
        }));
        const slots = { 45: opts.offhand ? { ...opts.offhand } : null };
        const traces = { digs: [], places: [], attacks: [], shieldUsed: 0, dropsCollected: [] };

        const giveToInv = (name, count = 1) => {
            const typeId = world.registry.itemsByName[name]?.id ?? world.registry.blocksByName[name]?.id ?? 999;
            const existing = invItems.find(i => i.name === name && i.count < 64);
            if (existing) {
                const add = Math.min(64 - existing.count, count);
                existing.count += add;
                if (count - add > 0) invItems.push({ name, type: typeId, count: count - add });
            } else {
                invItems.push({ name, type: typeId, count });
            }
        };

        const bot = Object.assign(emitter, {
            username: opts.name || 'HorizonBot',
            game: { dimension: world.dimension },
            health: opts.health ?? 20,
            food: opts.food ?? 20,
            time: { timeOfDay: opts.timeOfDay ?? 1000 },
            isRaining: Boolean(opts.isRaining),
            controlState: {},
            heldItem: null,
            isUsingHeldItem: false,
            players: world.players,
            entities: world.entities,
            registry: world.registry,
            entity: {
                id: 1,
                position: opts.position ? new Vec3(opts.position.x, opts.position.y, opts.position.z) : new Vec3(0.5, 64, 0.5),
                velocity: new Vec3(0, 0, 0),
                yaw: 0,
                pitch: 0,
                onGround: true,
                isInWater: false,
                isInLava: false,
            },
            inventory: {
                items: () => invItems,
                slots,
                emptySlotCount: () => Math.max(0, 36 - invItems.length),
            },
            blockAt: (pos) => world.getBlock(pos),
            findBlocks: ({ matching, maxDistance = 64, count = 64 }) => {
                const matchIds = Array.isArray(matching) ? new Set(matching) : (typeof matching === 'number' ? new Set([matching]) : null);
                const out = [];
                for (const [k, name] of world.blocks.entries()) {
                    const id = world.registry.blocksByName[name]?.id ?? -1;
                    const ok = typeof matching === 'function' ? matching({ name, type: id }) : matchIds?.has(id);
                    if (!ok) continue;
                    const [x, y, z] = k.split(',').map(Number);
                    const p = new Vec3(x, y, z);
                    if (bot.entity.position.distanceTo(p) <= maxDistance) {
                        out.push(p);
                    }
                }
                out.sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position));
                return out.slice(0, count);
            },
            findBlock: (q) => {
                const hits = bot.findBlocks({ ...q, count: 1 });
                return hits.length > 0 ? world.getBlock(hits[0]) : null;
            },
            lookAt: async () => {},
            look: async (yaw, pitch) => {
                bot.entity.yaw = yaw;
                bot.entity.pitch = pitch ?? 0;
            },
            setControlState: (k, v) => {
                bot.controlState[k] = v;
                if (k === 'forward' && v) {
                    const dx = -Math.sin(bot.entity.yaw || 0) * 0.7;
                    const dz = -Math.cos(bot.entity.yaw || 0) * 0.7;
                    const next = bot.entity.position.offset(dx, 0, dz);
                    const feet = world.getBlock(next);
                    if (feet.boundingBox !== 'block') {
                        bot.entity.position = next;
                    }
                }
            },
            clearControlStates: () => {
                for (const k of Object.keys(bot.controlState)) bot.controlState[k] = false;
            },
            equip: async (item, dest = 'hand') => {
                if (!item) return;
                if (dest === 'off-hand') slots[45] = item;
                else bot.heldItem = item;
            },
            activateItem: (offHand) => {
                if (offHand && slots[45]?.name === 'shield') {
                    bot.isUsingHeldItem = true;
                    traces.shieldUsed++;
                }
            },
            deactivateItem: () => {
                bot.isUsingHeldItem = false;
            },
            attack: (ent) => {
                traces.attacks.push(ent?.id ?? ent?.name);
                if (ent && typeof ent.health === 'number') {
                    ent.health -= 6;
                    if (ent.health <= 0) ent.isValid = false;
                }
            },
            toss: async (itemType, _meta, qty = 1) => {
                let rem = Number(qty) || 1;
                for (let i = invItems.length - 1; i >= 0 && rem > 0; i--) {
                    const it = invItems[i];
                    if (it.type !== itemType && it.name !== itemType) continue;
                    const take = Math.min(it.count, rem);
                    it.count -= take;
                    rem -= take;
                    if (it.count <= 0) invItems.splice(i, 1);
                }
            },
            tossStack: async (stack) => {
                const idx = invItems.indexOf(stack);
                if (idx >= 0) invItems.splice(idx, 1);
            },
            recipesFor: (id) => [{ result: { id } }],
            craft: async (recipe, times = 1) => {
                const outEntry = Object.entries(world.registry.itemsByName).find(([, v]) => v.id === recipe?.result?.id);
                const outName = outEntry?.[0] || 'coal_block';
                const revMap = { coal_block: 'coal', diamond_block: 'diamond', iron_block: 'iron_ingot', raw_iron_block: 'raw_iron' };
                const src = revMap[outName];
                if (src) {
                    let rem = times * 9;
                    for (let i = invItems.length - 1; i >= 0 && rem > 0; i--) {
                        if (invItems[i].name !== src) continue;
                        const take = Math.min(invItems[i].count, rem);
                        invItems[i].count -= take;
                        rem -= take;
                        if (invItems[i].count <= 0) invItems.splice(i, 1);
                    }
                }
                giveToInv(outName, times);
            },
            digTime: () => 15,
            dig: async (blk) => {
                if (!blk?.position) return;
                const pos = blk.position;
                const fresh = world.getBlock(pos);
                if (fresh.name === 'air') return;
                world.setBlock(pos.x, pos.y, pos.z, 'air');
                traces.digs.push({ name: fresh.name, x: pos.x, y: pos.y, z: pos.z });
                if (world.autoPickupDrops) {
                    const drop = getDropCandidatesForBlock(fresh.name)[0] || fresh.name;
                    giveToInv(drop, 1);
                    traces.dropsCollected.push(drop);
                }
            },
            placeBlock: async (refBlk, faceVec) => {
                if (!refBlk?.position || !faceVec) throw new Error('Invalid ref');
                const eye = bot.entity.position.offset(0, 1.62, 0);
                // Строгая Rust-проверка досягаемости из horizon-client/src/lan/guest.rs
                if (eye.distanceTo(refBlk.position.offset(0.5, 0.5, 0.5)) > 5.5) {
                    throw new Error('Rejecting UseItemOnPacket: out of reach');
                }
                const tp = refBlk.position.offset(faceVec.x, faceVec.y, faceVec.z);
                const blockName = bot.heldItem?.name || 'cobblestone';
                world.setBlock(tp.x, tp.y, tp.z, blockName);
                traces.places.push({ name: blockName, x: tp.x, y: tp.y, z: tp.z });
            },
            openContainer: async (blk) => {
                const k = world._k(blk.position.x, blk.position.y, blk.position.z);
                const list = world.containers.get(k) || [];
                return {
                    containerItems: () => list,
                    withdraw: async (type, _m, qty) => {
                        const idx = list.findIndex(i => i.type === type || i.name === type);
                        if (idx >= 0) {
                            const take = Math.min(list[idx].count, qty);
                            list[idx].count -= take;
                            giveToInv(list[idx].name, take);
                            if (list[idx].count <= 0) list.splice(idx, 1);
                        }
                    },
                    deposit: async (type, _m, qty) => {
                        const idx = invItems.findIndex(i => i.type === type || i.name === type);
                        if (idx >= 0) {
                            const dep = Math.min(invItems[idx].count, qty);
                            const name = invItems[idx].name;
                            invItems[idx].count -= dep;
                            if (invItems[idx].count <= 0) invItems.splice(idx, 1);
                            const existing = list.find(i => i.name === name);
                            if (existing) existing.count += dep;
                            else list.push({ name, type, count: dep });
                        }
                    },
                    close: async () => {},
                };
            },
            nearestEntity: (pred) => {
                const matches = Object.values(world.entities).filter(e => e && (!pred || pred(e)));
                matches.sort((a, b) => a.position.distanceTo(bot.entity.position) - b.position.distanceTo(bot.entity.position));
                return matches[0] || null;
            },
            pathfinder: {
                goal: null,
                setMovements: () => {},
                setGoal: (g) => { bot.pathfinder.goal = g; },
                goto: async (goal) => {
                    if (goal && goal.x != null && goal.z != null) {
                        bot.entity.position = new Vec3(
                            Math.floor(goal.x) + 0.5,
                            goal.y != null ? Math.floor(goal.y) : bot.entity.position.y,
                            Math.floor(goal.z) + 0.5
                        );
                    }
                },
            },
            _traces: traces,
        });

        return bot;
    }
}
