import * as skills from './library/skills.js';
import * as world from './library/world.js';
import * as mc from '../utils/mcdata.js';
import settings from './settings.js'
import convoManager from './conversation.js';

const _modeSayCooldown = new Map();

export function sweepModeSayCooldown(now = Date.now(), maxEntries = 50) {
    for (const [k, ts] of _modeSayCooldown.entries()) {
        if (now - ts >= 60000) {
            _modeSayCooldown.delete(k);
        }
    }
    while (_modeSayCooldown.size > maxEntries) {
        _modeSayCooldown.delete(_modeSayCooldown.keys().next().value);
    }
}

async function say(agent, message) {
    agent.bot.modes.behavior_log += message + '\n';
    if (agent.shut_up || !settings.narrate_behavior) return;
    if (settings.horizon_mode) {
        // В режиме Horizon никогда не спамим английскими логами режимов в чат
        if (!/[а-яё]/i.test(message)) return;
        const now = Date.now();
        const prev = _modeSayCooldown.get(message) || 0;
        if (now - prev < 15000) return;
        _modeSayCooldown.set(message, now);
        if (_modeSayCooldown.size > 50) {
            sweepModeSayCooldown(now, 50);
        }
    }
    agent.openChat(message);
}

// a mode is a function that is called every tick to respond immediately to the world
// it has the following fields:
// on: whether 'update' is called every tick
// active: whether an action has been triggered by the mode and hasn't yet finished
// paused: whether the mode is paused by another action that overrides the behavior (eg followplayer implements its own self defense)
// update: the function that is called every tick (if on is true)
// when a mode is active, it will trigger an action to be performed but won't wait for it to return output

// the order of this list matters! first modes will be prioritized
// while update functions are async, they should *not* be awaited longer than ~100ms as it will block the update loop
// to perform longer actions, use the execute function which won't block the update loop
const modes_list = [
    {
        name: 'self_preservation',
        description: 'Respond to drowning, burning, and damage at low health. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        fall_blocks: ['sand', 'gravel', 'concrete_powder'], // includes matching substrings like 'sandstone' and 'red_sand'
        update: async function (agent) {
            const bot = agent.bot;
            let block = bot.blockAt(bot.entity.position);
            let blockAbove = bot.blockAt(bot.entity.position.offset(0, 1, 0));
            if (!block) block = {name: 'air'}; // hacky fix when blocks are not loaded
            if (!blockAbove) blockAbove = {name: 'air'};
            const inFluid = Boolean(
                bot.entity.isInWater ||
                bot.entity.isInLava ||
                block.name === 'water' ||
                blockAbove.name === 'water' ||
                block.name === 'lava' ||
                blockAbove.name === 'lava'
            );
            if (!bot.vehicle && inFluid && (block.name === 'water' || blockAbove.name === 'water' || bot.entity.isInWater)) {
                // Держим прыжок в воде постоянно, чтобы бот всплывал и плыл, а не тонул
                bot.setControlState('jump', true);
            }
            else if (this.fall_blocks.some(name => blockAbove.name.includes(name))) {
                if (settings.horizon_mode && bot._horizonMiningProgress) {
                    return;
                }
                execute(this, agent, async () => {
                    await skills.moveAway(bot, 2);
                });
            }
            else if (block.name === 'lava' || block.name === 'fire' ||
                blockAbove.name === 'lava' || blockAbove.name === 'fire') {
                say(agent, settings.horizon_mode ? 'Горю! Ищу воду!' : 'I\'m on fire!');
                // if you have a water bucket, use it (not in the Nether where water evaporates)
                const isNetherDim = String(bot.game?.dimension || '').toLowerCase().includes('nether');
                let waterBucket = !isNetherDim ? bot.inventory.findInventoryItem('water_bucket') : null;
                if (waterBucket) {
                    execute(this, agent, async () => {
                        const pos = block.position || bot.entity.position;
                        let success = await skills.placeBlock(bot, 'water_bucket', pos.x, pos.y, pos.z);
                        if (success && !settings.horizon_mode) say(agent, 'Placed some water, ahhhh that\'s better!');
                    });
                }
                else {
                    execute(this, agent, async () => {
                        let waterBucket = !isNetherDim ? bot.inventory.findInventoryItem('water_bucket') : null;
                        if (waterBucket) {
                            const pos = block.position || bot.entity.position;
                            let success = await skills.placeBlock(bot, 'water_bucket', pos.x, pos.y, pos.z);
                            if (success && !settings.horizon_mode) say(agent, 'Placed some water, ahhhh that\'s better!');
                            return;
                        }
                        let nearestWater = world.getNearestBlock(bot, 'water', 20);
                        if (nearestWater) {
                            const pos = nearestWater.position;
                            let success = await skills.goToPosition(bot, pos.x, pos.y, pos.z, 0.2);
                            if (success && !settings.horizon_mode) say(agent, 'Found some water, ahhhh that\'s better!');
                            return;
                        }
                        await skills.moveAway(bot, 5);
                    });
                }
            }
            else if (!skills.isFleeing(bot) && Date.now() - bot.lastDamageTime < 3000 &&
                (bot.health < 5 || bot.lastDamageTaken >= bot.health) &&
                !String(agent.actions?.currentActionLabel || '').includes('action:fightDragon')) {
                say(agent, settings.horizon_mode ? 'Мало ХП, отступаю!' : 'I\'m dying!');
                execute(this, agent, async () => {
                    await skills.moveAway(bot, 20);
                });
            }
            else if (agent.isIdle() && !inFluid) {
                bot.clearControlStates(); // clear jump if not in danger/water or doing anything else
            }
        }
    },
    {
        name: 'unstuck',
        description: 'Attempt to get unstuck when in the same place for a while. Interrupts some actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        max_stuck_time: 20,
        update: async function (agent) {
            if (agent.isIdle() || !agent.actions.executing) return;
            const bot = agent.bot;
            agent.actions.progress?.observe(bot);
            if (!agent.actions.progress || agent.actions.progress.healthy(this.max_stuck_time*1000)) return;
            say(agent, 'I\'m stuck!');
            execute(this, agent, async () => {
                await skills.moveAway(bot, 3);
                say(agent, 'Trying another approach.');
            }, 0.25).catch(error => console.warn('Recovery failed:', error.message));
        }
    },
    {
        name: 'cowardice',
        description: 'Run away from enemies. Interrupts all actions.',
        interrupts: ['all'],
        on: true,
        active: false,
        update: async function (agent) {
            const enemy = world.getNearestEntityWhere(agent.bot, entity => mc.isHostile(entity), 16);
            if (enemy && await world.isClearPath(agent.bot, enemy)) {
                say(agent, `Aaa! A ${enemy.name.replace("_", " ")}!`);
                execute(this, agent, async () => {
                    await skills.avoidEnemies(agent.bot, 24);
                });
            }
        }
    },
    {
        name: 'self_defense',
        description: 'Attack nearby enemies carefully (including creepers via hit-and-step-back).',
        interrupts: ['all'],
        on: true,
        active: false,
        _lastCheckAt: 0,
        update: async function (agent) {
            const now = Date.now();
            const hurtRecently = now - (agent.bot._lastHurtAt || 0) < 4000;
            const fastAirCheck = settings.horizon_mode && now - (this._lastAirCheckAt || 0) >= 1100;
            if (!hurtRecently && !fastAirCheck && now - (this._lastCheckAt || 0) < 1500) return;
            const fullCheck = hurtRecently || now - (this._lastCheckAt || 0) >= 1500;
            if (fullCheck) this._lastCheckAt = now;
            this._lastAirCheckAt = now;

            if (agent.bot?._horizonCombatBusy || agent.bot?._horizonInSosBunker) return;
            const curLabel = agent.actions?.currentActionLabel;
            if (curLabel === 'action:fightMobSmart' || curLabel === 'action:guardPlayer' || curLabel === 'action:farmMobs' || curLabel === 'action:fightDragon' || curLabel === 'action:bridgeEndIsland' || curLabel === 'mode:self_defense') {
                return;
            }

            const miningNow = Boolean(settings.horizon_mode && agent.bot._horizonMiningProgress);
            const radius = miningNow ? (hurtRecently ? 6.0 : 3.2) : (settings.horizon_mode ? 5.5 : 8);
            const NEUTRAL_OR_FRIENDLY = new Set(['allay', 'enderman', 'piglin', 'zombified_piglin']);
            let enemy = fullCheck ? world.getNearestEntityWhere(agent.bot, entity => {
                if (!mc.isHostile(entity)) return false;
                if (settings.horizon_mode && NEUTRAL_OR_FRIENDLY.has(entity?.name)) {
                    if (entity.name === 'enderman') {
                        // Никогда не агриться на мирного эндермена (даже если бот только что получил урон от падения/ТП!)
                        return entity.metadata?.[17] === true || entity.metadata?.[18] === true ||
                            (hurtRecently && agent.bot._lastAttackerId === entity.id);
                    }
                    if (entity.name === 'allay') return false;
                    return hurtRecently && agent.bot._lastAttackerId === entity.id;
                }
                return true;
            }, radius) : null;
            const airborneSet = new Set(['phantom', 'blaze', 'ghast', 'vex', 'breeze']);
            if (!enemy && fullCheck && !miningNow && settings.horizon_mode) {
                const rangedSet = new Set(['skeleton', 'stray', 'bogged', 'pillager']);
                enemy = world.getNearestEntityWhere(agent.bot, entity => {
                    if (!rangedSet.has(entity?.name)) return false;
                    const livingFlags = Number(entity.metadata?.[8] ?? 0);
                    const mobFlags = Number(entity.metadata?.[15] ?? 0);
                    return hurtRecently || (livingFlags & 1) !== 0 || (mobFlags & 4) !== 0;
                }, 15);
            }
            // Раннее обнаружение только реально пикирующих/вплотную подлетевших летунов (без агра на высоко парящих фантомов)
            if (!enemy && !miningNow && settings.horizon_mode) {
                const botPos = agent.bot.entity?.position;
                const inv = agent.bot.inventory?.items?.() || [];
                const hasBowAndArrows = inv.some(i => i.name === 'bow' || i.name === 'crossbow') &&
                    inv.some(i => i.name === 'arrow' || i.name === 'spectral_arrow' || i.name === 'tipped_arrow');
                enemy = world.getNearestEntityWhere(agent.bot, entity => {
                    if (!airborneSet.has(entity?.name) || !entity?.position || !botPos) return false;
                    const dy = entity.position.y - botPos.y;
                    const dist = botPos.distanceTo(entity.position);
                    const diving = Number(entity.velocity?.y ?? 0) < -0.10;
                    if (entity.name === 'phantom') {
                        return (diving && dist <= 10.5 && dy <= 7.5) || (dist <= 4.8 && dy <= 4.0);
                    }
                    return hasBowAndArrows ? dist <= 16 : dist <= 9;
                }, 16);
            }
            if (!enemy) return;

            if (miningNow && !hurtRecently && agent.bot.entity.position.distanceTo(enemy.position) > 3.2) {
                return;
            }
            const isAirborneEnemy = airborneSet.has(enemy.name);
            if (hurtRecently || isAirborneEnemy || await world.isClearPath(agent.bot, enemy)) {
                if (settings.horizon_mode) {
                    const { fightMobSmart, equipBestWeapon } = await import('../horizon/horizon_skills.js');
                    execute(this, agent, async () => {
                        const dEn = agent.bot.entity?.position && enemy?.position
                            ? agent.bot.entity.position.distanceTo(enemy.position)
                            : 0;
                        const invM = agent.bot.inventory?.items?.() || [];
                        const hasBowM = invM.some(i => i.name === 'bow' || i.name === 'crossbow') &&
                            invM.some(i => i.name === 'arrow' || i.name === 'spectral_arrow' || i.name === 'tipped_arrow');
                        if (!(isAirborneEnemy && hasBowM && dEn > 4.5)) {
                            const weapon = await equipBestWeapon(agent.bot, enemy.name === 'phantom' ? { preferAxe: true } : { preferSword: true });
                            if (!weapon && enemy.name === 'enderman') {
                                // Безоружны против эндермена (нет меча и OP выкл.) — не лезем бить его землёй, отходим!
                                await skills.avoidEnemies(agent.bot, 14).catch(() => {});
                                return;
                            }
                        }
                        await fightMobSmart(agent.bot, enemy.name, 1, isAirborneEnemy ? 22 : 14, { silent: true, targetEntity: enemy });
                    });
                    return;
                }
                const creeper = enemy.name === 'creeper';
                say(agent, creeper ? 'Backing away from a creeper!' : `Fighting ${enemy.name}!`);
                execute(this, agent, async () => {
                    if (creeper) await skills.avoidEnemies(agent.bot, 8);
                    else await skills.defendSelf(agent.bot, 8);
                });
            }
        }
    },
    {
        name: 'hunting',
        description: 'Hunt nearby animals when idle.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,
        update: async function (agent) {
            const huntable = world.getNearestEntityWhere(agent.bot, entity => mc.isHuntable(entity), 8);
            if (huntable && await world.isClearPath(agent.bot, huntable)) {
                if (settings.horizon_mode) {
                    const { fightMobSmart } = await import('../horizon/horizon_skills.js');
                    execute(this, agent, async () => {
                        await fightMobSmart(agent.bot, huntable.name, 1, 14, { silent: true, targetEntity: huntable });
                    });
                    return;
                }
                execute(this, agent, async () => {
                    say(agent, `Hunting ${huntable.name}!`);
                    await skills.attackEntity(agent.bot, huntable);
                });
            }
        }
    },
    {
        name: 'item_collecting',
        description: 'Collect nearby items when idle.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,

        wait: 2, // number of seconds to wait after noticing an item to pick it up
        prev_item: null,
        noticed_at: -1,
        update: async function (agent) {
            let item = world.getNearestEntityWhere(agent.bot, entity => entity.name === 'item', 8);
            let empty_inv_slots = agent.bot.inventory.emptySlotCount();
            if (item && item !== this.prev_item && await world.isClearPath(agent.bot, item) && empty_inv_slots > 1) {
                if (this.noticed_at === -1) {
                    this.noticed_at = Date.now();
                }
                if (Date.now() - this.noticed_at > this.wait * 1000) {
                    say(agent, `Picking up item!`);
                    this.prev_item = item;
                    execute(this, agent, async () => {
                        await skills.pickupNearbyItems(agent.bot);
                    });
                    this.noticed_at = -1;
                }
            }
            else {
                this.noticed_at = -1;
            }
        }
    },
    {
        name: 'torch_placing',
        description: 'Place torches when idle and there are no torches nearby.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,
        cooldown: 5,
        last_place: Date.now(),
        update: function (agent) {
            if (world.shouldPlaceTorch(agent.bot)) {
                if (Date.now() - this.last_place < this.cooldown * 1000) return;
                execute(this, agent, async () => {
                    const pos = agent.bot.entity.position;
                    await skills.placeBlock(agent.bot, 'torch', pos.x, pos.y, pos.z, 'bottom', true);
                });
                this.last_place = Date.now();
            }
        }
    },
    {
        name: 'elbow_room',
        description: 'Move away from nearby players when idle.',
        interrupts: ['action:followPlayer'],
        on: true,
        active: false,
        distance: 0.5,
        update: async function (agent) {
            const player = world.getNearestEntityWhere(agent.bot, entity => entity.type === 'player', this.distance);
            if (player) {
                execute(this, agent, async () => {
                    // wait a random amount of time to avoid identical movements with other bots
                    const wait_time = Math.random() * 1000;
                    await new Promise(resolve => setTimeout(resolve, wait_time));
                    if (player.position.distanceTo(agent.bot.entity.position) < this.distance) {
                        await skills.moveAwayFromEntity(agent.bot, player, this.distance);
                    }
                });
            }
        }
    },
    {
        name: 'idle_staring',
        description: 'Animation to look around at entities when idle.',
        interrupts: [],
        on: true,
        active: false,

        staring: false,
        last_entity: null,
        next_change: 0,
        update: function (agent) {
            const entity = agent.bot.nearestEntity();
            let entity_in_view = entity && entity.position.distanceTo(agent.bot.entity.position) < 10 && entity.name !== 'enderman';
            if (entity_in_view && entity !== this.last_entity) {
                this.staring = true;
                this.last_entity = entity;
                this.next_change = Date.now() + Math.random() * 1000 + 4000;
            }
            if (entity_in_view && this.staring) {
                let isbaby = entity.type !== 'player' && entity.metadata[16];
                let height = isbaby ? entity.height/2 : entity.height;
                agent.bot.lookAt(entity.position.offset(0, height, 0));
            }
            if (!entity_in_view)
                this.last_entity = null;
            if (Date.now() > this.next_change) {
                // look in random direction
                this.staring = Math.random() < 0.3;
                if (!this.staring) {
                    const yaw = Math.random() * Math.PI * 2;
                    const pitch = (Math.random() * Math.PI/2) - Math.PI/4;
                    agent.bot.look(yaw, pitch, false);
                }
                this.next_change = Date.now() + Math.random() * 10000 + 2000;
            }
        }
    },
    {
        name: 'cheat',
        description: 'Use cheats to instantly place blocks and teleport.',
        interrupts: [],
        on: false,
        active: false,
        update: function (agent) { /* do nothing */ }
    }
];

async function execute(mode, agent, func, timeout=-1) {
    if (agent.self_prompter.isActive())
        agent.self_prompter.stopLoop();
    let interrupted_action = agent.actions.currentActionLabel;
    if (settings.horizon_mode && interrupted_action) {
        agent._horizonModeInterrupt = { mode: mode.name, action: interrupted_action, at: Date.now() };
    }
    mode.active = true;
    const modeRun = agent.actions.runAction(`mode:${mode.name}`, async () => {
        await func();
    }, { timeout });
    agent._horizonModePromise = modeRun;
    let code_return = null;
    try {
        code_return = await modeRun;
    } catch (err) {
        console.warn(`Mode ${mode.name} error:`, err?.message || err);
        return;
    } finally {
        if (agent._horizonModePromise === modeRun) agent._horizonModePromise = null;
        mode.active = false;
    }
    console.log(`Mode ${mode.name} finished executing, code_return: ${code_return?.message}`);

    let should_reprompt = 
        interrupted_action && // it interrupted a previous action
        !agent.actions.resume_func && // there is no resume function
        !agent.self_prompter.isActive() && // self prompting is not on
        (!code_return?.interrupted || code_return?.timedout); // this mode action was not interrupted by something else (its own timeout does not count)

    if (should_reprompt && !settings.horizon_mode) {
        // auto prompt to respond to the interruption
        let role = convoManager.inConversation() ? agent.last_sender : 'system';
        let logs = agent.bot.modes.flushBehaviorLog();
        agent.handleMessage(role, `(AUTO MESSAGE)Your previous action '${interrupted_action}' was interrupted by ${mode.name}.
        Your behavior log: ${logs}\nRespond accordingly.`);
    }
}

// Пер-агентная изоляция состояния режимов: ModeController не хранит прямых ссылок на agent
const _controllerRuntime = new WeakMap();

function createModesForAgent() {
    const list = modes_list.map(m => ({ ...m }));
    const map = {};
    for (const m of list) {
        map[m.name] = m;
    }
    return { list, map };
}

class ModeController {
    /*
    SECURITY WARNING:
    ModesController must be reference isolated. Do not store references to external objects like `agent`.
    This object is accessible by LLM generated code, so any stored references are also accessible.
    This can be used to expose sensitive information by malicious prompters.
    */
    constructor() {
        this.behavior_log = '';
    }

    exists(mode_name) {
        const rt = _controllerRuntime.get(this);
        return rt?.map[mode_name] != null;
    }

    setOn(mode_name, on) {
        const rt = _controllerRuntime.get(this);
        if (rt?.map[mode_name]) rt.map[mode_name].on = on;
    }

    isOn(mode_name) {
        const rt = _controllerRuntime.get(this);
        return Boolean(rt?.map[mode_name]?.on);
    }

    pause(mode_name) {
        const rt = _controllerRuntime.get(this);
        if (rt?.map[mode_name]) rt.map[mode_name].paused = true;
    }

    unpause(mode_name) {
        const rt = _controllerRuntime.get(this);
        const mode = rt?.map[mode_name];
        if (!mode) return;
        if (mode.unpause && mode.paused) {
            mode.unpause();
        }
        mode.paused = false;
    }

    unPauseAll() {
        const rt = _controllerRuntime.get(this);
        if (!rt) return;
        for (let mode of rt.list) {
            if (mode.paused) console.log(`Unpausing mode ${mode.name}`);
            this.unpause(mode.name);
        }
    }

    getMiniDocs() { // no descriptions
        const rt = _controllerRuntime.get(this);
        let res = 'Agent Modes:';
        for (let mode of rt?.list || []) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on})`;
        }
        return res;
    }

    getDocs() {
        const rt = _controllerRuntime.get(this);
        let res = 'Agent Modes:';
        for (let mode of rt?.list || []) {
            let on = mode.on ? 'ON' : 'OFF';
            res += `\n- ${mode.name}(${on}): ${mode.description}`;
        }
        return res;
    }

    async update() {
        const rt = _controllerRuntime.get(this);
        if (!rt?.agent) return;
        const ownerAgent = rt.agent;
        if (ownerAgent.isIdle()) {
            this.unPauseAll();
        }
        for (let mode of rt.list) {
            const curAct = ownerAgent.actions?.currentActionLabel;
            const inActiveCombat = Boolean(ownerAgent.bot?._horizonCombatBusy) ||
                curAct === 'action:fightMobSmart' || curAct === 'action:guardPlayer' || curAct === 'action:farmMobs' || curAct === 'action:fightDragon' || curAct === 'action:bridgeEndIsland' || curAct === 'mode:self_defense';
            let interruptible = (mode.interrupts.some(i => i === 'all') && !(mode.name === 'self_defense' && inActiveCombat)) ||
                mode.interrupts.some(i => i === curAct);
            if (mode.on && !mode.paused && !mode.active && (ownerAgent.isIdle() || interruptible)) {
                await mode.update(ownerAgent);
            }
            if (mode.active) break;
        }
    }

    flushBehaviorLog() {
        const log = this.behavior_log;
        this.behavior_log = '';
        return log;
    }

    getJson() {
        const rt = _controllerRuntime.get(this);
        let res = {};
        for (let mode of rt?.list || []) {
            res[mode.name] = mode.on;
        }
        return res;
    }

    loadJson(json) {
        const rt = _controllerRuntime.get(this);
        for (let mode of rt?.list || []) {
            if (json[mode.name] != undefined) {
                mode.on = json[mode.name];
            }
        }
    }
}

export function initModes(agent) {
    const { list, map } = createModesForAgent();
    const controller = new ModeController();
    _controllerRuntime.set(controller, { agent, modesList: list, list, map });
    // the mode controller is added to the bot object so it is accessible from anywhere the bot is used
    agent.bot.modes = controller;
    if (agent.task) {
        agent.bot.restrict_to_inventory = agent.task.restrict_to_inventory;
    }
    let modes_json = agent.prompter?.getInitModes?.();
    if (modes_json) {
        agent.bot.modes.loadJson(modes_json);
    }
    if (settings.horizon_mode) {
        // Отключаем дёрганые и спамящие фоновые режимы (трусость перед криперами, кручение головой, факелы, случайную охоту)
        agent.bot.modes.loadJson({
            cowardice: false,
            idle_staring: false,
            elbow_room: false,
            torch_placing: false,
            hunting: false,
            item_collecting: false,
            unstuck: false,
            self_defense: true,
            self_preservation: true,
        });
    }
}
