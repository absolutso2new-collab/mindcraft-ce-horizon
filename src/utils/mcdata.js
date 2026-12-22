import minecraftData from 'minecraft-data';
import settings from '../agent/settings.js';
import { guardBotActions } from '../agent/action_context.js';
import { createBot } from 'mineflayer';
import prismarine_items from 'prismarine-item';
import { pathfinder } from 'mineflayer-pathfinder';
import { plugin as pvp } from 'mineflayer-pvp';
import { plugin as collectblock } from 'mineflayer-collectblock';
import { loader as autoEat } from 'mineflayer-auto-eat';
import plugin from 'mineflayer-armor-manager';
const armorManager = plugin;
let mc_version = settings.minecraft_version;
let mcdata = null;
let Item = null;

const FABRIC_REGISTRY_SYNC = 'fabric:registry/sync';
const FABRIC_REGISTRY_SYNC_COMPLETE = 'fabric:registry/sync/complete';

/**
 * Completes Fabric API's configuration-phase registry handshake.
 *
 * Fabric servers advertise the serverbound completion channel through
 * minecraft:register. Advertising the matching clientbound sync channel lets
 * Fabric send its registry map; Mineflayer can then finish configuration after
 * acknowledging that map. Servers without Fabric API are left untouched.
 */
function enableFabricRegistrySync(bot) {
    let registrySyncAdvertised = false;

    bot._client.on('custom_payload', (packet) => {
        const channels = Array.isArray(packet.data) ? packet.data : [];

        if (packet.channel === 'minecraft:register'
            && channels.includes(FABRIC_REGISTRY_SYNC_COMPLETE)
            && !registrySyncAdvertised) {
            registrySyncAdvertised = true;
            bot._client.write('custom_payload', {
                channel: 'minecraft:register',
                data: Buffer.from(FABRIC_REGISTRY_SYNC, 'ascii')
            });
            return;
        }

        if (packet.channel === FABRIC_REGISTRY_SYNC && registrySyncAdvertised) {
            bot._client.write('custom_payload', {
                channel: FABRIC_REGISTRY_SYNC_COMPLETE,
                data: Buffer.alloc(0)
            });
        }
    });
}

/**
 * @typedef {string} ItemName
 * @typedef {string} BlockName
*/

// Woods whose trees have logs. Newer woods are listed with the version that added them; on an older
// version their names match nothing, so the list can run ahead of the game.
export const WOOD_TYPES = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry',
    'pale_oak', // 1.21.4+
    'poplar'];  // 26.3+
export const MATCHING_WOOD_BLOCKS = [
    'log',
    'planks',
    'sign',
    'boat',
    'fence_gate',
    'door',
    'fence',
    'slab',
    'stairs',
    'button',
    'pressure_plate',
    'trapdoor'
]
export const WOOL_COLORS = [
    'white',
    'orange',
    'magenta',
    'light_blue',
    'yellow',
    'lime',
    'pink',
    'gray',
    'light_gray',
    'cyan',
    'purple',
    'blue',
    'brown',
    'green',
    'red',
    'black'
]
// Doors a hand can open (iron doors need redstone). Newer ones are listed with the version that added
// them; on an older version their names match nothing, so the list can run ahead of the game.
export const HAND_OPENED_DOORS = [
    'oak_door', 'spruce_door', 'birch_door', 'jungle_door', 'acacia_door', 'dark_oak_door',
    'mangrove_door', 'cherry_door', 'bamboo_door', 'crimson_door', 'warped_door',
    'copper_door', 'exposed_copper_door', 'weathered_copper_door', 'oxidized_copper_door', // 1.21+
    'waxed_copper_door', 'waxed_exposed_copper_door', 'waxed_weathered_copper_door', 'waxed_oxidized_copper_door', // 1.21+
    'pale_oak_door', // 1.21.4+
    'poplar_door', // 26.3+
]


/**
 * Throttle position packets to avoid kicks on Paper/Spigot servers.
 * Paper enforces stricter packet rate limits than vanilla, causing ECONNRESET
 * when mineflayer sends position updates faster than 50ms apart.
 *
 * Only while the client does not end its own ticks. From 1.21.2 a client that does sends tick_end after
 * each tick's movement, so it sends at most one position packet per tick already. A packet held back by
 * the timer here would be written outside its tick, next to the following tick's own position packet,
 * and a newer server kicks that ("Invalid move player packet received").
 */
export function throttlePositionPackets(bot) {
    let lastPositionUpdate = 0;
    let lastLookUpdate = 0;
    let pendingPositionPacket = null;
    let pendingPositionPayload = null;
    let pendingLookPacket = null;
    let pendingLookPayload = null;
    let endsOwnTicks = false;
    let positionSentThisTick = false;
    let cachedSupportsTickEnd = null;
    let lastHeldSlot = null;
    let lastHeldSlotAt = 0;
    let lastPlayerInputKey = '';
    let lastPlayerInputAt = 0;
    let packetWindowStart = Date.now();
    let packetWindowCount = 0;
    const POSITION_THROTTLE_MS = 50;
    const NONCRITICAL_DROPPABLE = new Set(['look', 'arm_animation']);
    const originalWrite = bot._client.write.bind(bot._client);

    function hasTickEndPacket() {
        if (cachedSupportsTickEnd !== null && bot.version) {
            return cachedSupportsTickEnd;
        }
        const ver = bot.version || mc_version || settings.minecraft_version;
        if (!ver || ver === 'auto') return false;
        try {
            const data = minecraftData(ver);
            const supported = Boolean(data?.protocol?.play?.toServer?.types?.packet_tick_end);
            if (bot.version) cachedSupportsTickEnd = supported;
            return supported;
        } catch {
            return false;
        }
    }

    let lastValidFlags = null;

    function normalizePositionData(data) {
        if (!data || typeof data !== 'object') return data;
        if (data.flags && typeof data.flags === 'object') {
            lastValidFlags = {
                onGround: Boolean(data.flags.onGround),
                hasHorizontalCollision: Boolean(data.flags.hasHorizontalCollision),
            };
            return data;
        }
        if (!hasTickEndPacket() && !lastValidFlags) {
            return data;
        }
        return {
            ...data,
            flags: lastValidFlags
                ? { ...lastValidFlags, onGround: data.onGround != null ? Boolean(data.onGround) : lastValidFlags.onGround }
                : { onGround: Boolean(data.onGround), hasHorizontalCollision: Boolean(data.hasHorizontalCollision ?? false) },
        };
    }

    function safeWrite(name, data) {
        if (bot._client.ended || bot._client.socket?.destroyed) return undefined;
        const now = Date.now();
        if (now - packetWindowStart >= 1000) {
            packetWindowStart = now;
            packetWindowCount = 0;
        }
        if (packetWindowCount >= 250 && NONCRITICAL_DROPPABLE.has(name)) {
            return;
        }
        packetWindowCount++;
        const payload = (name === 'position' || name === 'position_look') ? normalizePositionData(data) : data;
        try {
            return originalWrite(name, payload);
        } catch (err) {
            console.warn('[PacketGuard] safeWrite failed:', name, err?.message || err);
            return undefined;
        }
    }

    const onPhysicsTick = () => {
        if (!hasTickEndPacket() || endsOwnTicks) {
            positionSentThisTick = false;
            return;
        }
        if (bot._client.ended || bot._client.socket?.destroyed) return;
        if (bot._client.state && bot._client.state !== 'play') return;
        positionSentThisTick = false;
        safeWrite('tick_end', {});
    };
    if (typeof bot.on === 'function') {
        bot.on('physicsTick', onPhysicsTick);
        bot.once?.('end', () => {
            bot.removeListener?.('physicsTick', onPhysicsTick);
            if (pendingPositionPacket) { clearTimeout(pendingPositionPacket); pendingPositionPacket = null; }
            if (pendingLookPacket) { clearTimeout(pendingLookPacket); pendingLookPacket = null; }
        });
    }

    bot._client.write = function(name, data) {
        if (bot._client.ended || bot._client.socket?.destroyed) return;
        if (name === 'keep_alive') return originalWrite(name, data);
        if (data && typeof data === 'object') {
            if ((name === 'position' || name === 'position_look') &&
                (!Number.isFinite(data.x) || !Number.isFinite(data.y) || !Number.isFinite(data.z))) {
                return undefined;
            }
            if ((name === 'look' || name === 'position_look') &&
                (!Number.isFinite(data.yaw) || !Number.isFinite(data.pitch))) {
                return undefined;
            }
        }
        const now = Date.now();
        if (name === 'held_item_slot') {
            const slot = data?.slotId;
            if (slot === lastHeldSlot && now - lastHeldSlotAt < 200) {
                return;
            }
            lastHeldSlot = slot;
            lastHeldSlotAt = now;
        }
        if (name === 'player_input') {
            const inp = data?.inputs || data || {};
            const key = `${Boolean(inp.forward)}:${Boolean(inp.backward)}:${Boolean(inp.left)}:${Boolean(inp.right)}:${Boolean(inp.jump)}:${Boolean(inp.shift ?? inp.sneak)}:${Boolean(inp.sprint)}`;
            if (key === lastPlayerInputKey && now - lastPlayerInputAt < 80) {
                return;
            }
            lastPlayerInputKey = key;
            lastPlayerInputAt = now;
        }

        if (name === 'tick_end') {
            endsOwnTicks = true;
            positionSentThisTick = false;
            if (pendingPositionPacket) {
                clearTimeout(pendingPositionPacket);
                pendingPositionPacket = null;
                pendingPositionPayload = null;
            }
            if (pendingLookPacket) {
                clearTimeout(pendingLookPacket);
                pendingLookPacket = null;
                pendingLookPayload = null;
            }
            return safeWrite(name, data);
        }
        const isPositionPacket = name === 'position' || name === 'position_look';
        if (isPositionPacket && hasTickEndPacket()) {
            if (!endsOwnTicks && positionSentThisTick) {
                safeWrite('tick_end', {});
            }
            const res = safeWrite(name, data);
            positionSentThisTick = true;
            return res;
        }

        // Разделяем троттлинг position и look, чтобы look не блокировал пакет падения position перед критом!
        if (!endsOwnTicks && isPositionPacket) {
            if (now - lastPositionUpdate < POSITION_THROTTLE_MS) {
                pendingPositionPayload = { name, data };
                if (!pendingPositionPacket) {
                    pendingPositionPacket = setTimeout(() => {
                        const payload = pendingPositionPayload;
                        pendingPositionPacket = null;
                        pendingPositionPayload = null;
                        lastPositionUpdate = Date.now();
                        if (payload) safeWrite(payload.name, payload.data);
                    }, POSITION_THROTTLE_MS - (now - lastPositionUpdate));
                }
                return;
            }
            lastPositionUpdate = now;
            if (pendingPositionPacket) {
                clearTimeout(pendingPositionPacket);
                pendingPositionPacket = null;
                pendingPositionPayload = null;
            }
        } else if (!endsOwnTicks && name === 'look') {
            if (now - lastLookUpdate < POSITION_THROTTLE_MS) {
                pendingLookPayload = { name, data };
                if (!pendingLookPacket) {
                    pendingLookPacket = setTimeout(() => {
                        const payload = pendingLookPayload;
                        pendingLookPacket = null;
                        pendingLookPayload = null;
                        lastLookUpdate = Date.now();
                        if (payload) safeWrite(payload.name, payload.data);
                    }, POSITION_THROTTLE_MS - (now - lastLookUpdate));
                }
                return;
            }
            lastLookUpdate = now;
            if (pendingLookPacket) {
                clearTimeout(pendingLookPacket);
                pendingLookPacket = null;
                pendingLookPayload = null;
            }
        }
        return safeWrite(name, data);
    };
}

export function initBot(username) {
    mc_version = settings.minecraft_version;
    const options = {
        username: username,
        host: settings.host,
        port: settings.port,
        auth: settings.auth,
        version: mc_version,
        maxCatchupTicks: 1,           // Prevent Windows timer jitter from bursting 4 physics teleports in 1ms
        checkTimeoutInterval: 60000,  // 60s keep-alive check (default 30s) — reduces disconnects on slow servers
        closeTimeout: 120000,         // Allow heavy 1.21+ configuration/chunk streams through ViaProxy
        physicsEnabled: false,        // Enable only after spawn so configuration phase stays clean
    }
    if (!mc_version || mc_version === "auto") {
        delete options.version;
    }

    const bot = createBot(options);
    bot._client.on('login', packet => {
        const seed = packet.worldState?.hashedSeed ?? packet.hashedSeed;
        if (seed != null) bot.worldIdentity = String(seed);
    });

    enableFabricRegistrySync(bot);

    throttlePositionPackets(bot);

    // Suppress PartialReadError for non-critical packets
    // Paper servers sometimes send packets that node-minecraft-protocol
    // can't fully parse (scoreboard, resource_pack, custom_payload, etc.)
    // These errors crash the bot but the packets aren't needed for gameplay
    const originalEmit = bot._client.emit.bind(bot._client);
    bot._client.emit = function(event, ...args) {
        if (event === 'error' && args[0]) {
            const err = args[0];
            const errStr = err instanceof Error ? err.message : String(err);
            if (/PartialReadError|Deserialization error|Chunk size is|Unknown entity/i.test(errStr)) {
                console.warn('[mcdata] Suppressed non-fatal packet error:', errStr.substring(0, 120));
                return true; // Swallow the error
            }
        }
        return originalEmit(event, ...args);
    };

    bot.loadPlugin(pathfinder);
    if (bot.pathfinder) {
        bot.pathfinder.thinkTimeout = 3000;
        bot.pathfinder.tickTimeout = 25;
    }
    bot.loadPlugin(pvp);
    bot.loadPlugin(collectblock);
    bot.loadPlugin(autoEat);
    if (!settings.horizon_mode) {
        bot.loadPlugin(armorManager); // auto equip armor (disabled in horizon mode so enchantments aren't overwritten)
    }
    bot.once('spawn', () => {
        bot.physicsEnabled = true;
        guardBotActions(bot);
    });
    bot.once('resourcePack', () => {
        bot.acceptResourcePack();
    });

    let lastLoopTick = Date.now();
    const loopWatchdog = setInterval(() => {
        const now = Date.now();
        const drift = now - lastLoopTick - 1000;
        if (drift > 3000) {
            console.warn(`[EventLoop] Blocked for ~${drift}ms (risk of keep_alive timeout)`);
        }
        lastLoopTick = now;
    }, 1000);
    loopWatchdog.unref?.();
    bot.once('end', () => clearInterval(loopWatchdog));

bot.once('login', () => {
    if (!settings.minecraft_version || settings.minecraft_version === 'auto') {
        mc_version = bot.version;
    } else {
        mc_version = settings.minecraft_version;
    }
    mcdata = minecraftData(mc_version);
    Item = prismarine_items(mc_version);
});

    return bot;
}

export function isHuntable(mob) {
    if (!mob || !mob.name) return false;
    const animals = ['chicken', 'cow', 'llama', 'mooshroom', 'pig', 'rabbit', 'sheep'];
    return animals.includes(mob.name.toLowerCase()) && !mob.metadata?.[16]; // metadata 16 is not baby
}

export function isHostile(mob) {
    if (!mob || !mob.name) return false;
    return  (mob.type === 'mob' || mob.type === 'hostile') && mob.name !== 'iron_golem' && mob.name !== 'snow_golem' && mob.name !== 'allay';
}

// blocks that don't work with collectBlock, need to be manually collected
export function mustCollectManually(blockName) {
    // all crops (that aren't normal blocks), torches, buttons, levers, redstone,
    const full_names = ['wheat', 'carrots', 'potatoes', 'beetroots', 'nether_wart', 'cocoa', 'sugar_cane', 'kelp', 'short_grass', 'fern', 'tall_grass', 'bamboo',
        'poppy', 'dandelion', 'blue_orchid', 'allium', 'azure_bluet', 'oxeye_daisy', 'cornflower', 'lilac', 'wither_rose', 'lily_of_the_valley', 'wither_rose',
        'lever', 'redstone_wire', 'lantern']
    const partial_names = ['sapling', 'torch', 'button', 'carpet', 'pressure_plate', 'mushroom', 'tulip', 'bush', 'vines', 'fern']
    return full_names.includes(blockName.toLowerCase()) || partial_names.some(partial => blockName.toLowerCase().includes(partial));
}

export function getItemId(itemName) {
    let item = mcdata.itemsByName[itemName];
    if (item) {
        return item.id;
    }
    return null;
}

export function getItemName(itemId) {
    let item = mcdata.items[itemId]
    if (item) {
        return item.name;
    }
    return null;
}

export function getBlockId(blockName) {
    let block = mcdata.blocksByName[blockName];
    if (block) {
        return block.id;
    }
    return null;
}

export function getBlockName(blockId) {
    let block = mcdata.blocks[blockId]
    if (block) {
        return block.name;
    }
    return null;
}

export function getEntityId(entityName) {
    let entity = mcdata.entitiesByName[entityName];
    if (entity) {
        return entity.id;
    }
    return null;
}

export function getAllItems(ignore) {
    if (!ignore) {
        ignore = [];
    }
    let items = []
    for (const itemId in mcdata.items) {
        const item = mcdata.items[itemId];
        if (!ignore.includes(item.name)) {
            items.push(item);
        }
    }
    return items;
}

export function getAllItemIds(ignore) {
    const items = getAllItems(ignore);
    let itemIds = [];
    for (const item of items) {
        itemIds.push(item.id);
    }
    return itemIds;
}

export function getAllBlocks(ignore) {
    if (!ignore) {
        ignore = [];
    }
    let blocks = []
    for (const blockId in mcdata.blocks) {
        const block = mcdata.blocks[blockId];
        if (!ignore.includes(block.name)) {
            blocks.push(block);
        }
    }
    return blocks;
}

export function getAllBlockIds(ignore) {
    const blocks = getAllBlocks(ignore);
    let blockIds = [];
    for (const block of blocks) {
        blockIds.push(block.id);
    }
    return blockIds;
}

export function getAllBiomes() {
    return mcdata.biomes;
}

export function getItemCraftingRecipes(itemName) {
    let itemId = getItemId(itemName);
    if (!mcdata.recipes[itemId]) {
        return null;
    }

    let recipes = [];
    for (let r of mcdata.recipes[itemId]) {
        let recipe = {};
        let ingredients = [];
        if (r.ingredients) {
            ingredients = r.ingredients;
        } else if (r.inShape) {
            ingredients = r.inShape.flat();
        }
        for (let ingredient of ingredients) {
            let ingredientName = getItemName(ingredient);
            if (ingredientName === null) continue;
            if (!recipe[ingredientName])
                recipe[ingredientName] = 0;
            recipe[ingredientName]++;
        }
        recipes.push([
            recipe,
            {craftedCount : r.result.count}
        ]);
    }
    // sort recipes by if their ingredients include common items
    const commonItems = ['oak_planks', 'oak_log', 'coal', 'cobblestone'];
    recipes.sort((a, b) => {
        let commonCountA = Object.keys(a[0]).filter(key => commonItems.includes(key)).reduce((acc, key) => acc + a[0][key], 0);
        let commonCountB = Object.keys(b[0]).filter(key => commonItems.includes(key)).reduce((acc, key) => acc + b[0][key], 0);
        return commonCountB - commonCountA;
    });

    return recipes;
}

export function isSmeltable(itemName) {
    const misc_smeltables = ['beef', 'chicken', 'cod', 'mutton', 'porkchop', 'rabbit', 'salmon', 'tropical_fish', 'potato', 'kelp', 'sand', 'cobblestone', 'clay_ball'];
    return itemName.includes('raw') || itemName.includes('log') || misc_smeltables.includes(itemName);
}

export function getSmeltingFuel(bot) {
    let fuel = bot.inventory.items().find(i => i.name === 'coal' || i.name === 'charcoal' || i.name === 'blaze_rod')
    if (fuel)
        return fuel;
    fuel = bot.inventory.items().find(i => i.name.includes('log') || i.name.includes('planks'))
    if (fuel)
        return fuel;
    return bot.inventory.items().find(i => i.name === 'coal_block' || i.name === 'lava_bucket');
}

export function getFuelSmeltOutput(fuelName) {
    if (fuelName === 'coal' || fuelName === 'charcoal')
        return 8;
    if (fuelName === 'blaze_rod')
        return 12;
    if (fuelName.includes('log') || fuelName.includes('planks'))
        return 1.5
    if (fuelName === 'coal_block')
        return 80;
    if (fuelName === 'lava_bucket')
        return 100;
    return 0;
}

export function getItemSmeltingIngredient(itemName) {
    return {    
        baked_potato: 'potato',
        steak: 'beef',
        cooked_beef: 'beef',
        cooked_chicken: 'chicken',
        cooked_cod: 'cod',
        cooked_mutton: 'mutton',
        cooked_porkchop: 'porkchop',
        cooked_rabbit: 'rabbit',
        cooked_salmon: 'salmon',
        dried_kelp: 'kelp',
        iron_ingot: 'raw_iron',
        gold_ingot: 'raw_gold',
        copper_ingot: 'raw_copper',
        glass: 'sand'
    }[itemName];
}

export function getItemBlockSources(itemName) {
    let itemId = getItemId(itemName);
    let sources = [];
    for (let block of getAllBlocks()) {
        if (block.drops.includes(itemId)) {
            sources.push(block.name);
        }
    }
    return sources;
}

export function getItemAnimalSource(itemName) {
    return {    
        beef: 'cow',
        chicken: 'chicken',
        cod: 'cod',
        mutton: 'sheep',
        porkchop: 'pig',
        rabbit: 'rabbit',
        salmon: 'salmon',
        leather: 'cow',
        wool: 'sheep'
    }[itemName];
}

export function getBlockTool(blockName) {
    let block = mcdata.blocksByName[blockName];
    if (!block || !block.harvestTools) {
        return null;
    }
    return getItemName(Object.keys(block.harvestTools)[0]);  // Double check first tool is always simplest
}

export function makeItem(name, amount=1) {
    return new Item(getItemId(name), amount);
}

/**
 * Returns the number of ingredients required to use the recipe once.
 * 
 * @param {Recipe} recipe
 * @returns {Object<mc.ItemName, number>} an object describing the number of each ingredient.
 */
export function ingredientsFromPrismarineRecipe(recipe) {
    let requiredIngedients = {};
    if (recipe.inShape)
        for (const ingredient of recipe.inShape.flat()) {
            if(ingredient.id<0) continue; //prismarine-recipe uses id -1 as an empty crafting slot
            const ingredientName = getItemName(ingredient.id);
            requiredIngedients[ingredientName] ??=0;
            requiredIngedients[ingredientName] += ingredient.count;
        }
    if (recipe.ingredients)
        for (const ingredient of recipe.ingredients) {
            if(ingredient.id<0) continue;
            const ingredientName = getItemName(ingredient.id);
            requiredIngedients[ingredientName] ??=0;
            requiredIngedients[ingredientName] -= ingredient.count;
            //Yes, the `-=` is intended.
            //prismarine-recipe uses positive numbers for the shaped ingredients but negative for unshaped.
            //Why this is the case is beyond my understanding.
        }
    return requiredIngedients;
}

/**
 * Calculates the number of times an action, such as a crafing recipe, can be completed before running out of resources.
 * @template T - doesn't have to be an item. This could be any resource.
 * @param {Object.<T, number>} availableItems - The resources available; e.g, `{'cobble_stone': 7, 'stick': 10}`
 * @param {Object.<T, number>} requiredItems - The resources required to complete the action once; e.g, `{'cobble_stone': 3, 'stick': 2}`
 * @param {boolean} discrete - Is the action discrete?
 * @returns {{num: number, limitingResource: (T | null)}} the number of times the action can be completed and the limmiting resource; e.g `{num: 2, limitingResource: 'cobble_stone'}`
 */
export function calculateLimitingResource(availableItems, requiredItems, discrete=true) {
    let limitingResource = null;
    let num = Infinity;
    for (const itemType in requiredItems) {
        if (availableItems[itemType] < requiredItems[itemType] * num) {
            limitingResource = itemType;
            num = availableItems[itemType] / requiredItems[itemType];
        }
    }
    if(discrete) num = Math.floor(num);
    return {num, limitingResource}
}

let loopingItems = new Set();

export function initializeLoopingItems() {

    loopingItems = new Set(['coal',
        'wheat',
        'bone_meal',
        'diamond',
        'emerald',
        'raw_iron',
        'raw_gold',
        'redstone',
        'blue_wool',
        'packed_mud',
        'raw_copper',
        'iron_ingot',
        'dried_kelp',
        'gold_ingot',
        'slime_ball',
        'black_wool',
        'quartz_slab',
        'copper_ingot',
        'lapis_lazuli',
        'honey_bottle',
        'rib_armor_trim_smithing_template',
        'eye_armor_trim_smithing_template',
        'vex_armor_trim_smithing_template',
        'dune_armor_trim_smithing_template',
        'host_armor_trim_smithing_template',
        'tide_armor_trim_smithing_template',
        'wild_armor_trim_smithing_template',
        'ward_armor_trim_smithing_template',
        'coast_armor_trim_smithing_template',
        'spire_armor_trim_smithing_template',
        'snout_armor_trim_smithing_template',
        'shaper_armor_trim_smithing_template',
        'netherite_upgrade_smithing_template',
        'raiser_armor_trim_smithing_template',
        'sentry_armor_trim_smithing_template',
        'silence_armor_trim_smithing_template',
        'wayfinder_armor_trim_smithing_template']);
}


/**
 * Gets a detailed plan for crafting an item considering current inventory
 */
export function getDetailedCraftingPlan(targetItem, count = 1, current_inventory = {}) {
    initializeLoopingItems();
    if (!targetItem || count <= 0 || !getItemId(targetItem)) {
        return "Invalid input. Please provide a valid item name and positive count.";
    }

    if (isBaseItem(targetItem)) {
        const available = current_inventory[targetItem] || 0;
        if (available >= count) return "You have all required items already in your inventory!";
        return `${targetItem} is a base item, you need to find ${count - available} more in the world`;
    }

    const inventory = { ...current_inventory };
    const leftovers = {};
    const plan = craftItem(targetItem, count, inventory, leftovers);
    return formatPlan(targetItem, plan);
}

function isBaseItem(item) {
    return loopingItems.has(item) || getItemCraftingRecipes(item) === null;
}

function craftItem(item, count, inventory, leftovers, crafted = { required: {}, steps: [], leftovers: {} }) {
    // Check available inventory and leftovers first
    const availableInv = inventory[item] || 0;
    const availableLeft = leftovers[item] || 0;
    const totalAvailable = availableInv + availableLeft;

    if (totalAvailable >= count) {
        // Use leftovers first, then inventory
        const useFromLeft = Math.min(availableLeft, count);
        leftovers[item] = availableLeft - useFromLeft;
        
        const remainingNeeded = count - useFromLeft;
        if (remainingNeeded > 0) {
            inventory[item] = availableInv - remainingNeeded;
        }
        return crafted;
    }

    // Use whatever is available
    const stillNeeded = count - totalAvailable;
    if (availableLeft > 0) leftovers[item] = 0;
    if (availableInv > 0) inventory[item] = 0;

    if (isBaseItem(item)) {
        crafted.required[item] = (crafted.required[item] || 0) + stillNeeded;
        return crafted;
    }

    const recipe = getItemCraftingRecipes(item)?.[0];
    if (!recipe) {
        crafted.required[item] = stillNeeded;
        return crafted;
    }

    const [ingredients, result] = recipe;
    const craftedPerRecipe = result.craftedCount;
    const batchCount = Math.ceil(stillNeeded / craftedPerRecipe);
    const totalProduced = batchCount * craftedPerRecipe;

    // Add excess to leftovers
    if (totalProduced > stillNeeded) {
        leftovers[item] = (leftovers[item] || 0) + (totalProduced - stillNeeded);
    }

    // Process each ingredient
    for (const [ingredientName, ingredientCount] of Object.entries(ingredients)) {
        const totalIngredientNeeded = ingredientCount * batchCount;
        craftItem(ingredientName, totalIngredientNeeded, inventory, leftovers, crafted);
    }

    // Add crafting step
    const stepIngredients = Object.entries(ingredients)
        .map(([name, amount]) => `${amount * batchCount} ${name}`)
        .join(' + ');
    crafted.steps.push(`Craft ${stepIngredients} -> ${totalProduced} ${item}`);

    return crafted;
}

function formatPlan(targetItem, { required, steps, leftovers }) {
    const lines = [];

    if (Object.keys(required).length > 0) {
        lines.push('You are missing the following items:');
        Object.entries(required).forEach(([item, count]) => 
            lines.push(`- ${count} ${item}`));
        lines.push('\nOnce you have these items, here\'s your crafting plan:');
    } else {
        lines.push('You have all items required to craft this item!');
        lines.push('Here\'s your crafting plan:');
    }

    lines.push('');
    lines.push(...steps);

    if (Object.keys(required).some(item => item.includes('oak')) && !targetItem.includes('oak')) {
        lines.push('Note: Any varient of wood can be used for this recipe.');
    }

    if (Object.keys(leftovers).length > 0) {
        lines.push('\nYou will have leftover:');
        Object.entries(leftovers).forEach(([item, count]) => 
            lines.push(`- ${count} ${item}`));
    }

    return lines.join('\n');
}
