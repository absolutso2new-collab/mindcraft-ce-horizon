import { Vec3 } from 'vec3';
import * as skills from '../library/skills.js';
import * as horizonSkills from '../../horizon/horizon_skills.js';
import { runServerSlashCommand } from '../../horizon/server_commands.js';
import { makeSkillResult, toToolResult } from '../../horizon/skill_result.js';
import settings from '../settings.js';
import convoManager from '../conversation.js';

function finishHorizonSkill(agent, res) {
    const norm = makeSkillResult(res);
    if (agent) {
        agent._horizonLastSkillResult = norm;
    }
    if (norm.messageRu) {
        skills.log(agent.bot, norm.messageRu);
        return toToolResult(norm);
    }
    return Boolean(norm.ok);
}


function runAsAction (actionFn, resume = false, timeout = -1) {
    let actionLabel = null;  // Will be set on first use
    
    const invoke = async function (agent, args, structured) {
        // Set actionLabel only once, when the action is first created
        if (!actionLabel) {
            const actionObj = actionsList.find(a => a.perform === wrappedAction);
            actionLabel = actionObj.name.substring(1); // Remove the ! prefix
        }

        const actionFnWithAgent = async () => {
            return await actionFn(agent, ...args);
        };
        const code_return = await agent.actions.runAction(`action:${actionLabel}`, actionFnWithAgent, { timeout, resume });
        if (structured) return code_return;
        if (code_return.interrupted && !code_return.timedout)
            return;
        return code_return.message;
    }

    const wrappedAction = (agent, ...args) => invoke(agent, args, false);
    wrappedAction.structured = (agent, ...args) => invoke(agent, args, true);
    return wrappedAction;
}

export const actionsList = [
    {
        name: '!newAction',
        description: 'Perform new and unknown custom behaviors that are not available as a command.', 
        params: {
            'prompt': { type: 'string', description: 'A natural language prompt to guide code generation. Make a detailed step-by-step plan.' }
        },
        perform: async function(agent, prompt) {
            // just ignore prompt - it is now in context in chat history
            if (!settings.allow_insecure_coding) { 
                agent.openChat('newAction is disabled. Enable with allow_insecure_coding=true in settings.js');
                return "newAction not allowed! Code writing is disabled in settings. Notify the user.";
            }
            let result = "";
            const actionFn = async () => {
                try {
                    result = await agent.coder.generateCode(agent.history);
                } catch (e) {
                    result = 'Error generating code: ' + e.toString();
                }
            };
            await agent.actions.runAction('action:newAction', actionFn, {timeout: settings.code_timeout_mins});
            return result;
        }
    },
    {
        name: '!stop',
        description: 'Force stop all actions and commands that are currently executing.',
        perform: async function (agent) {
            await agent.actions.stop();
            agent.clearBotLogs();
            agent.actions.cancelResume();
            agent.bot.emit('idle');
            let msg = 'Agent stopped.';
            if (agent.self_prompter.isActive())
                msg += ' Self-prompting still active.';
            return msg;
        }
    },
    {
        name: '!stfu',
        description: 'Stop all chatting and self prompting, but continue current action.',
        perform: async function (agent) {
            agent.openChat('Shutting up.');
            agent.shutUp();
            return;
        }
    },
    {
        name: '!restart',
        description: 'Restart the agent process.',
        perform: async function (agent) {
            agent.cleanKill();
        }
    },
    {
        name: '!clearChat',
        description: 'Clear the chat history.',
        perform: async function (agent) {
            agent.history.clear();
            return agent.name + "'s chat history was cleared, starting new conversation from scratch.";
        }
    },
    {
        name: '!goToPlayer',
        description: 'Go to the given player.',
        params: {
            'player_name': {type: 'string', description: 'The name of the player to go to.'},
            'closeness': {type: 'float', description: 'How close to get to the player.', domain: [0, Infinity]}
        },
        perform: runAsAction(async (agent, player_name, closeness) => {
            return await skills.goToPlayer(agent.bot, player_name, closeness);
        })
    },
    {
        name: '!followPlayer',
        description: 'Endlessly follow the given player.',
        params: {
            'player_name': {type: 'string', description: 'name of the player to follow.'},
            'follow_dist': {type: 'float', description: 'The distance to follow from.', domain: [0, Infinity]}
        },
        perform: runAsAction(async (agent, player_name, follow_dist) => {
            if (settings.horizon_mode) {
                return await horizonSkills.followPlayerSmart(agent.bot, player_name, follow_dist);
            }
            await skills.followPlayer(agent.bot, player_name, follow_dist);
        }, true)
    },
    {
        name: '!goToCoordinates',
        description: 'Go to the given x, y, z location.',
        params: {
            'x': {type: 'float', description: 'The x coordinate.', domain: [-Infinity, Infinity]},
            'y': {type: 'float', description: 'The y coordinate.', domain: [-64, 320, '[]']},
            'z': {type: 'float', description: 'The z coordinate.', domain: [-Infinity, Infinity]},
            'closeness': {type: 'float', description: 'How close to get to the location.', domain: [0, Infinity]}
        },
        perform: runAsAction(async (agent, x, y, z, closeness) => {
            return await skills.goToPosition(agent.bot, x, y, z, closeness);
        })
    },
    {
        name: '!searchForBlock',
        description: 'Find and go to the nearest block of a given type in a given range.',
        params: {
            'type': { type: 'BlockName', description: 'The block type to go to.' },
            'search_range': { type: 'float', description: 'The range to search for the block. Minimum 32.', domain: [10, 512] }
        },
        perform: runAsAction(async (agent, block_type, range) => {
            if (range < 32) {
                skills.log(agent.bot, `Minimum search range is 32.`);
                range = 32;
            }
            return await skills.goToNearestBlock(agent.bot, block_type, 4, range);
        })
    },
    {
        name: '!searchForEntity',
        description: 'Find and go to the nearest entity of a given type in a given range.',
        params: {
            'type': { type: 'string', description: 'The type of entity to go to.' },
            'search_range': { type: 'float', description: 'The range to search for the entity.', domain: [32, 512] }
        },
        perform: runAsAction(async (agent, entity_type, range) => {
            return await skills.goToNearestEntity(agent.bot, entity_type, 4, range);
        })
    },
    {
        name: '!moveAway',
        description: 'Move away from the current location in any direction by a given distance.',
        params: {'distance': { type: 'float', description: 'The distance to move away.', domain: [0, Infinity] }},
        perform: runAsAction(async (agent, distance) => {
            return await skills.moveAway(agent.bot, distance);
        })
    },
    {
        name: '!rememberHere',
        description: 'Save the current location with a given name.',
        params: {'name': { type: 'string', description: 'The name to remember the location as.' }},
        perform: async function (agent, name) {
            const pos = agent.bot.entity.position;
            agent.memory_bank?.rememberPlace?.(name, pos.x, pos.y, pos.z);
            agent._horizonWorldMemory?.syncPlacesFromMemoryBank?.(agent.memory_bank);
            return `Location saved as "${name}".`;
        }
    },
    {
        name: '!goToRememberedPlace',
        description: 'Go to a saved location.',
        params: {'name': { type: 'string', description: 'The name of the location to go to.' }},
        perform: runAsAction(async (agent, name) => {
            const pos = agent.memory_bank.recallPlace(name);
            if (!pos) {
                skills.log(agent.bot, `No location named "${name}" saved.`);
                return false;
            }
            return await skills.goToPosition(agent.bot, pos[0], pos[1], pos[2], 1);
        })
    },
    {
        name: '!givePlayer',
        description: 'Give the specified item to the given player.',
        params: { 
            'player_name': { type: 'string', description: 'The name of the player to give the item to.' }, 
            'item_name': { type: 'ItemName', description: 'The name of the item to give.' },
            'num': { type: 'int', description: 'The number of items to give.', domain: [1, Number.MAX_SAFE_INTEGER] }
        },
        perform: runAsAction(async (agent, player_name, item_name, num) => {
            return await skills.giveToPlayer(agent.bot, item_name, player_name, num);
        })
    },
    {
        name: '!consume',
        description: 'Eat/drink the given item.',
        params: {'item_name': { type: 'ItemName', description: 'The name of the item to consume.' }},
        perform: runAsAction(async (agent, item_name) => {
            return await skills.consume(agent.bot, item_name);
        })
    },
    {
        name: '!equip',
        description: 'Equip the given item.',
        params: {'item_name': { type: 'ItemName', description: 'The name of the item to equip.' }},
        perform: runAsAction(async (agent, item_name) => {
            return await skills.equip(agent.bot, item_name);
        })
    },
    {
        name: '!putInChest',
        description: 'Put the given item in the nearest chest or barrel.',
        params: {
            'item_name': { type: 'ItemName', description: 'The name of the item to put in the chest.' },
            'num': { type: 'int', description: 'The number of items to put in the chest.', domain: [1, Number.MAX_SAFE_INTEGER] }
        },
        perform: runAsAction(async (agent, item_name, num) => {
            return await skills.putInChest(agent.bot, item_name, num);
        })
    },
    {
        name: '!takeFromChest',
        description: 'Take the given items from the nearest chest or barrel.',
        params: {
            'item_name': { type: 'ItemName', description: 'The name of the item to take.' },
            'num': { type: 'int', description: 'The number of items to take.', domain: [1, Number.MAX_SAFE_INTEGER] }
        },
        perform: runAsAction(async (agent, item_name, num) => {
            return await skills.takeFromChest(agent.bot, item_name, num);
        })
    },
    {
        name: '!viewChest',
        description: 'View the items/counts of the nearest chest or barrel.',
        params: { },
        perform: runAsAction(async (agent) => {
            return await skills.viewChest(agent.bot);
        })
    },
    {
        name: '!discard',
        description: 'Discard the given item from the inventory.',
        params: {
            'item_name': { type: 'ItemName', description: 'The name of the item to discard.' },
            'num': { type: 'int', description: 'The number of items to discard.', domain: [1, Number.MAX_SAFE_INTEGER] }
        },
        perform: runAsAction(async (agent, item_name, num) => {
            const start_loc = agent.bot.entity.position.clone();
            await skills.moveAway(agent.bot, 5);
            const discarded = await skills.discard(agent.bot, item_name, num);
            await skills.goToPosition(agent.bot, start_loc.x, start_loc.y, start_loc.z, 0);
            return discarded;
        })
    },
    {
        name: '!collectBlocks',
        description: 'Collect the nearest blocks of a given type.',
        params: {
            'type': { type: 'BlockName', description: 'The block type to collect.' },
            'num': { type: 'int', description: 'The number of blocks to collect.', domain: [1, Number.MAX_SAFE_INTEGER] }
        },
        perform: runAsAction(async (agent, type, num) => {
            return await skills.collectBlockResult(agent.bot, type, num);
        }, false, 10) // 10 minute timeout
    },
    {
        name: '!craftRecipe',
        description: 'Craft the given recipe a given number of times.',
        params: {
            'recipe_name': { type: 'ItemName', description: 'The name of the output item to craft.' },
            'num': { type: 'int', description: 'The number of times to craft the recipe. This is NOT the number of output items, as it may craft many more items depending on the recipe.', domain: [1, Number.MAX_SAFE_INTEGER] }
        },
        perform: runAsAction(async (agent, recipe_name, num) => {
            return await skills.craftRecipe(agent.bot, recipe_name, num);
        })
    },
    {
        name: '!smeltItem',
        description: 'Smelt the given item the given number of times.',
        params: {
            'item_name': { type: 'ItemName', description: 'The name of the input item to smelt.' },
            'num': { type: 'int', description: 'The number of times to smelt the item.', domain: [1, Number.MAX_SAFE_INTEGER] }
        },
        perform: runAsAction(async (agent, item_name, num) => {
            return await skills.smeltItem(agent.bot, item_name, num);
        })
    },
    {
        name: '!clearFurnace',
        description: 'Take all items out of the nearest furnace.',
        params: { },
        perform: runAsAction(async (agent) => {
            return await skills.clearNearestFurnace(agent.bot);
        })
    },
    {
        name: '!placeHere',
        description: 'Place a given block in the current location. Do NOT use to build structures, only use for single blocks/torches.',
        params: {'type': { type: 'BlockOrItemName', description: 'The block type to place.' }},
        perform: runAsAction(async (agent, type) => {
            let pos = agent.bot.entity.position;
            return await skills.placeBlock(agent.bot, type, pos.x, pos.y, pos.z);
        })
    },
    {
        name: '!placeBlockNear',
        description: 'Smartly place a single block or boat on a clear nearby spot (or water for boats) next to the owner.',
        params: {
            'type': { type: 'BlockOrItemName', description: 'Block or boat item name.' },
            'owner_name': { type: 'string', description: 'Owner player name.' }
        },
        perform: runAsAction(async (agent, type, owner_name) => {
            const res = await horizonSkills.placeBlockNearSmart(agent.bot, type, owner_name);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!attack',
        description: 'Attack and kill the nearest entity of a given type.',
        params: {'type': { type: 'string', description: 'The type of entity to attack.'}},
        perform: runAsAction(async (agent, type) => {
            return await skills.attackNearest(agent.bot, type, true);
        })
    },
    {
        name: '!attackPlayer',
        description: 'Attack a specific player until they die or run away. Remember this is just a game and does not cause real life harm.',
        params: {'player_name': { type: 'string', description: 'The name of the player to attack.'}},
        perform: runAsAction(async (agent, player_name) => {
            let player = agent.bot.players[player_name]?.entity;
            if (!player) {
                skills.log(agent.bot, `Could not find player ${player_name}.`);
                return false;
            }
            return await skills.attackEntity(agent.bot, player, true);
        })
    },
    {
        name: '!goToBed',
        description: 'Go to the nearest bed and sleep.',
        perform: runAsAction(async (agent) => {
            return await skills.goToBed(agent.bot);
        })
    },
    {
        name: '!stay',
        description: 'Stay in the current location no matter what. Pauses all modes.',
        params: {'type': { type: 'int', description: 'The number of seconds to stay. -1 for forever.', domain: [-1, Number.MAX_SAFE_INTEGER] }},
        perform: runAsAction(async (agent, seconds) => {
            return await skills.stay(agent.bot, seconds);
        })
    },
    {
        name: '!setMode',
        description: 'Set a mode to on or off. A mode is an automatic behavior that constantly checks and responds to the environment.',
        params: {
            'mode_name': { type: 'string', description: 'The name of the mode to enable.' },
            'on': { type: 'boolean', description: 'Whether to enable or disable the mode.' }
        },
        perform: async function (agent, mode_name, on) {
            const modes = agent.bot.modes;
            if (!modes.exists(mode_name))
            return `Mode ${mode_name} does not exist.` + modes.getDocs();
            if (modes.isOn(mode_name) === on)
            return `Mode ${mode_name} is already ${on ? 'on' : 'off'}.`;
            modes.setOn(mode_name, on);
            return `Mode ${mode_name} is now ${on ? 'on' : 'off'}.`;
        }
    },
    {
        name: '!goal',
        description: 'Set a goal prompt to endlessly work towards with continuous self-prompting.',
        params: {
            'selfPrompt': { type: 'string', description: 'The goal prompt.' },
        },
        perform: async function (agent, prompt) {
            if (convoManager.inConversation()) {
                agent.self_prompter.setPromptPaused(prompt);
            }
            else {
                agent.self_prompter.start(prompt);
            }
        }
    },
    {
        name: '!endGoal',
        description: 'Call when you have accomplished your goal. It will stop self-prompting and the current action. ',
        perform: async function (agent) {
            agent.self_prompter.stop();
            return 'Self-prompting stopped.';
        }
    },
    {
        name: '!showVillagerTrades',
        description: 'Show trades of a specified villager.',
        params: {'id': { type: 'int', description: 'The id number of the villager that you want to trade with.' }},
        perform: runAsAction(async (agent, id) => {
            return await skills.showVillagerTrades(agent.bot, id);
        })
    },
    {
        name: '!tradeWithVillager',
        description: 'Trade with a specified villager.',
        params: {
            'id': { type: 'int', description: 'The id number of the villager that you want to trade with.' },
            'index': { type: 'int', description: 'The index of the trade you want executed (1-indexed).', domain: [1, Number.MAX_SAFE_INTEGER] },
            'count': { type: 'int', description: 'How many times that trade should be executed.', domain: [1, Number.MAX_SAFE_INTEGER] },
        },
        perform: runAsAction(async (agent, id, index, count) => {
            return await skills.tradeWithVillager(agent.bot, id, index, count);
        })
    },
    {
        name: '!startConversation',
        description: 'Start a conversation with a bot. (FOR OTHER BOTS ONLY)',
        params: {
            'player_name': { type: 'string', description: 'The name of the player to send the message to.' },
            'message': { type: 'string', description: 'The message to send.' },
        },
        perform: async function (agent, player_name, message) {
            if (!convoManager.isOtherAgent(player_name))
                return player_name + ' is not a bot, cannot start conversation.';
            if (convoManager.inConversation() && !convoManager.inConversation(player_name)) 
                convoManager.forceEndCurrentConversation();
            else if (convoManager.inConversation(player_name))
                agent.history.add('system', 'You are already in conversation with ' + player_name + '. Don\'t use this command to talk to them.');
            convoManager.startConversation(player_name, message);
        }
    },
    {
        name: '!endConversation',
        description: 'End the conversation with the given bot. (FOR OTHER BOTS ONLY)',
        params: {
            'player_name': { type: 'string', description: 'The name of the player to end the conversation with.' }
        },
        perform: async function (agent, player_name) {
            if (!convoManager.inConversation(player_name))
                return `Not in conversation with ${player_name}.`;
            convoManager.endConversation(player_name);
            return `Converstaion with ${player_name} ended.`;
        }
    },
    {
        name: '!lookAtPlayer',
        description: 'Look at a player or look in the same direction as the player.',
        params: {
            'player_name': { type: 'string', description: 'Name of the target player' },
            'direction': {
                type: 'string',
                description: 'How to look ("at": look at the player, "with": look in the same direction as the player)',
            }
        },
        perform: async function(agent, player_name, direction) {
            if (direction !== 'at' && direction !== 'with') {
                return "Invalid direction. Use 'at' or 'with'.";
            }
            if (!agent.vision_interpreter) {
                return "Vision is disabled.";
            }
            let result = "";
            const actionFn = async () => {
                result = await agent.vision_interpreter.lookAtPlayer(player_name, direction);
            };
            await agent.actions.runAction('action:lookAtPlayer', actionFn);
            return result;
        }
    },
    {
        name: '!lookAtPosition',
        description: 'Look at specified coordinates.',
        params: {
            'x': { type: 'int', description: 'x coordinate' },
            'y': { type: 'int', description: 'y coordinate' },
            'z': { type: 'int', description: 'z coordinate' }
        },
        perform: async function(agent, x, y, z) {
            if (!agent.vision_interpreter) {
                return "Vision is disabled.";
            }
            let result = "";
            const actionFn = async () => {
                result = await agent.vision_interpreter.lookAtPosition(x, y, z);
            };
            await agent.actions.runAction('action:lookAtPosition', actionFn);
            return result;
        }
    },
    {
        name: '!digDown',
        description: 'Digs down a specified distance. Will stop if it reaches lava, water, or a fall of >=4 blocks below the bot.',
        params: {'distance': { type: 'int', description: 'Distance to dig down', domain: [1, Number.MAX_SAFE_INTEGER] }},
        perform: runAsAction(async (agent, distance) => {
            return await skills.digDown(agent.bot, distance);
        })
    },
    {
        name: '!goToSurface',
        description: 'Moves the bot to the highest block above it (usually the surface).',
        params: {},
        perform: runAsAction(async (agent) => {
            return await skills.goToSurface(agent.bot);
        })
    },
    {
        name: '!useOn',
        description: 'Use (right click) the given tool on the nearest target of the given type.',
        params: {
            'tool_name': { type: 'string', description: 'Name of the tool to use, or "hand" for no tool.' },
            'target': { type: 'string', description: 'The target as an entity type, block type, or "nothing" for no target.' }
        },
        perform: runAsAction(async (agent, tool_name, target) => {
            return await skills.useToolOn(agent.bot, tool_name, target);
        })
    },
    {
        name: '!guardPlayer',
        description: 'Follow and actively guard a player against nearby hostile mobs.',
        params: {
            'player_name': { type: 'string', description: 'Player name to guard.' },
            'follow_dist': { type: 'float', description: 'Follow distance.', domain: [1, 32, '[]'] },
            'guard_radius': { type: 'float', description: 'Hostile detection radius around the player.', domain: [4, 48, '[]'] }
        },
        perform: runAsAction(async (agent, player_name, follow_dist, guard_radius) => {
            return await horizonSkills.guardPlayer(agent.bot, player_name, follow_dist, guard_radius);
        }, true)
    },
    {
        name: '!fightMobSmart',
        description: 'Fight a mob or hostile targets using critical hits, creeper evasion, bow sniping, and iron golem pillar tactics.',
        params: {
            'target': { type: 'string', description: 'Mob type or "hostile".' },
            'count': { type: 'int', description: 'Number of targets to defeat.', domain: [1, 65] },
            'radius': { type: 'float', description: 'Search radius.', domain: [4, 257] },
            'force_bow': { type: 'boolean', description: 'Optional: force bow/crossbow ranged combat.', optional: true }
        },
        perform: runAsAction(async (agent, target, count, radius, force_bow) => {
            const res = await horizonSkills.fightMobSmart(agent.bot, target, count, radius, {
                forceBow: Boolean(force_bow),
                returnDetail: true,
            });
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!pickupItems',
        description: 'Pick up nearby dropped items, optionally filtered by item name or family.',
        params: {
            'item_filter': { type: 'string', description: 'Optional item name/family or empty string.' },
            'radius': { type: 'float', description: 'Search radius.', domain: [2, 64, '[]'] }
        },
        perform: runAsAction(async (agent, item_filter, radius) => {
            const res = await horizonSkills.pickupItems(agent.bot, item_filter || null, radius, { returnDetail: true });
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!giveSafe',
        description: 'Give an item (or "__all__") to a player and step back safely so the bot does not re-pick it.',
        params: {
            'player_name': { type: 'string', description: 'Target player name.' },
            'item_name': { type: 'string', description: 'Item id, family, or "__all__".' },
            'num': { type: 'int', description: 'Count or -1 for all.', domain: [-1, Number.MAX_SAFE_INTEGER] }
        },
        perform: runAsAction(async (agent, player_name, item_name, num) => {
            const res = await horizonSkills.giveToPlayerSafe(agent.bot, player_name, item_name, num);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!collectAndDeliver',
        description: 'Collect blocks of a given name or family, pick up drops, and deliver them to the player.',
        params: {
            'player_name': { type: 'string', description: 'Player to deliver to.' },
            'block': { type: 'string', description: 'Block name or family.' },
            'count': { type: 'int', description: 'Number of blocks to mine.', domain: [1, 641] }
        },
        perform: runAsAction(async (agent, player_name, block, count) => {
            const res = await horizonSkills.collectAndDeliver(agent.bot, player_name, block, count);
            if (res?.status === 'need_ingredients') {
                agent._horizonPendingCraft = {
                    itemName: res.itemName,
                    count: res.count,
                    missing: res.missing,
                    sender: res.sender || player_name,
                    expiresAt: Date.now() + 180000,
                };
            }
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!collectSmart',
        description: 'Collect resources naturally (chops trees trunk-by-trunk, mines ores safely) and picks up drops.',
        params: {
            'block': { type: 'string', description: 'Block name or family.' },
            'count': { type: 'int', description: 'Number of blocks to mine.', domain: [1, 641] }
        },
        perform: runAsAction(async (agent, block, count) => {
            const sender = agent._horizonLastSender || agent.last_sender || null;
            const res = await horizonSkills.collectResourceSmart(agent.bot, block, count, sender, false);
            if (res?.status === 'need_ingredients') {
                agent._horizonPendingCraft = {
                    itemName: res.itemName,
                    count: res.count,
                    missing: res.missing,
                    sender: res.sender || sender,
                    expiresAt: Date.now() + 180000,
                };
            }
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!equipSmart',
        description: 'Equip best matching item/weapon/tool/armor/totem to main hand, off-hand, or armor slots.',
        params: {
            'item_or_category': { type: 'string', description: 'Item name or category (sword, pickaxe, axe, armor, totem_of_undying).' },
            'hand': { type: 'string', description: 'hand or off-hand.' }
        },
        perform: runAsAction(async (agent, item_or_category, hand) => {
            const res = await horizonSkills.equipSmart(agent.bot, item_or_category, hand || 'hand');
            if (res?.status === 'missing_equip_item') {
                agent._horizonPendingEquip = {
                    hand: res.hand || hand || 'hand',
                    expiresAt: Date.now() + 180000,
                };
            }
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!searchBlockSafe',
        description: 'Safely locate and approach nearest block/ore without digging into water or lava.',
        params: {
            'block': { type: 'string', description: 'Block name or family.' },
            'range': { type: 'int', description: 'Search radius.', domain: [8, 257] }
        },
        perform: runAsAction(async (agent, block, range) => {
            const r = range || 64;
            agent._horizonLastSearch = { kind: 'block', target: block, range: r };
            const res = await horizonSkills.searchBlockSafe(agent.bot, block, r, false);
            agent._horizonLastBlockedTarget = res?.blockedTarget || null;
            agent._horizonLastFoundBlock = res?.foundBlock || null;
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!excavateSpace',
        description: 'Dig a pit or carve a room into a wall.',
        params: {
            'width': { type: 'int', description: 'Width.', domain: [2, 9, '[]'] },
            'length': { type: 'int', description: 'Length.', domain: [2, 9, '[]'] },
            'height': { type: 'int', description: 'Depth/height.', domain: [2, 5, '[]'] },
            'mode': { type: 'string', description: 'pit or room.' }
        },
        perform: runAsAction(async (agent, width, length, height, mode) => {
            const res = await horizonSkills.excavateSpace(agent.bot, width, length, height, mode || 'pit');
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!buildShelter',
        description: 'Build a simple protective shelter around the bot using blocks in inventory.',
        params: {
            'size': { type: 'int', description: 'Width/length of shelter.', domain: [4, 8, '[]'] },
            'auto_gather': { type: 'boolean', description: 'Gather missing blocks automatically if needed.', optional: true },
            'material': { type: 'string', description: 'Optional preferred block name (e.g. oak_planks, cobblestone, dirt).', optional: true }
        },
        perform: runAsAction(async (agent, size, auto_gather, material) => {
            const res = await horizonSkills.buildQuickShelter(agent.bot, size || 5, Boolean(auto_gather), material || null);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!clearBlocksNearby',
        description: 'Remove nearby blocks matching comma-separated names (e.g. torch,wall_torch).',
        params: {
            'block_names': { type: 'string', description: 'Comma-separated block names.' },
            'radius': { type: 'float', description: 'Search radius.', domain: [2, 25] }
        },
        perform: runAsAction(async (agent, block_names, radius) => {
            const res = await horizonSkills.clearBlocksNearby(agent.bot, block_names || 'torch,wall_torch', radius || 12);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!eatBest',
        description: 'Eat the best available food item in inventory.',
        params: {},
        perform: runAsAction(async (agent) => {
            return await horizonSkills.eatBestFood(agent.bot);
        })
    },
    {
        name: '!craftSmart',
        description: 'Craft an item; if ingredients are missing, asks a nearby player or gathers/smelts them automatically.',
        params: {
            'item_name': { type: 'string', description: 'Item name to craft.' },
            'count': { type: 'int', description: 'Quantity to craft.', domain: [1, 256, '[]'] },
            'sender': { type: 'string', description: 'Requesting player name or empty string.' },
            'skip_ask': { type: 'boolean', description: 'If true, gather missing ingredients without asking player.' }
        },
        perform: runAsAction(async (agent, item_name, count, sender, skip_ask) => {
            const res = await horizonSkills.craftSmart(agent.bot, item_name, count, sender || null, Boolean(skip_ask));
            if (res?.status === 'need_ingredients') {
                agent._horizonPendingCraft = {
                    itemName: res.itemName,
                    count: res.count,
                    missing: res.missing,
                    sender: res.sender || sender || null,
                    expiresAt: Date.now() + 180000,
                };
            }
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!waitPickupAndCraft',
        description: 'Approach player, pick up dropped ingredients, and craft the requested item.',
        params: {
            'sender': { type: 'string', description: 'Player dropping ingredients.' },
            'item_name': { type: 'string', description: 'Item name to craft.' },
            'count': { type: 'int', description: 'Quantity to craft.', domain: [1, 257] }
        },
        perform: runAsAction(async (agent, sender, item_name, count) => {
            const res = await horizonSkills.waitPickupAndCraft(agent.bot, sender, item_name, count);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!mineDeepOre',
        description: 'Safely dig a staircase down to target ore Y-level while avoiding water/lava.',
        params: {
            'block': { type: 'string', description: 'Ore block or family.' },
            'max_steps': { type: 'int', description: 'Maximum staircase steps.', domain: [4, 129] }
        },
        perform: runAsAction(async (agent, block, max_steps) => {
            const sender = agent._horizonLastSender || agent.last_sender || null;
            const res = await horizonSkills.mineDeepOreSafe(agent.bot, block, max_steps, sender, false);
            if (res?.status === 'need_ingredients') {
                agent._horizonPendingCraft = {
                    itemName: res.itemName,
                    count: res.count,
                    missing: res.missing,
                    sender: res.sender || sender,
                    expiresAt: Date.now() + 180000,
                };
            }
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!recoverLoot',
        description: 'Navigate to the saved last death position and pick up dropped loot.',
        params: {},
        perform: runAsAction(async (agent) => {
            let pos = agent._lastDeathPos || null;
            if (!pos && agent.memory_bank?.recallPlace) {
                const saved = agent.memory_bank.recallPlace('last_death_position');
                if (saved) pos = { x: saved[0], y: saved[1], z: saved[2] };
            }
            const res = await horizonSkills.recoverDeathLoot(agent.bot, pos);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!depositAll',
        description: 'Deposit non-gear, non-food resources into the nearest chest or barrel.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.depositAllToChest(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!takeCategoryFromChest',
        description: 'Withdraw an item or category (food, ore, log, etc.) from the nearest chest.',
        params: {
            'item_or_category': { type: 'string', description: 'Item name or category.' },
            'count': { type: 'int', description: 'Maximum count to withdraw.', domain: [1, 256, '[]'] }
        },
        perform: runAsAction(async (agent, item_or_category, count) => {
            const res = await horizonSkills.takeCategoryFromChest(agent.bot, item_or_category, count);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!collectAndStore',
        description: 'Collect resources and deposit the drops into the nearest chest.',
        params: {
            'block': { type: 'string', description: 'Block name or family.' },
            'count': { type: 'int', description: 'Number of blocks to mine.', domain: [1, 641] },
            'sender': { type: 'string', description: 'Requesting player name or empty string.' }
        },
        perform: runAsAction(async (agent, block, count, sender) => {
            const res = await horizonSkills.collectAndStore(agent.bot, block, count, sender || null);
            if (res?.status === 'need_ingredients') {
                agent._horizonPendingCraft = {
                    itemName: res.itemName,
                    count: res.count,
                    missing: res.missing,
                    sender: res.sender || sender || null,
                    expiresAt: Date.now() + 180000,
                };
            }
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!smeltAll',
        description: 'Smelt all raw iron, gold, and copper ores in inventory.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.smeltAllOres(agent.bot);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!tunnelSafeTo',
        description: 'Safely dig a tunnel/path around chasms and fluids to target coordinates.',
        params: {
            'x': { type: 'int', description: 'Target X coordinate.', domain: [-30000000, 30000000] },
            'y': { type: 'int', description: 'Target Y coordinate.', domain: [-64, 321] },
            'z': { type: 'int', description: 'Target Z coordinate.', domain: [-30000000, 30000000] }
        },
        perform: runAsAction(async (agent, x, y, z) => {
            const res = await horizonSkills.tunnelSafelyTo(agent.bot, { x, y, z }, 40);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!serverCmd',
        description: 'Execute a Minecraft server slash command (/tp, /give, /weather, etc.) if OP/cheats are enabled.',
        params: {
            'command': { type: 'string', description: 'Minecraft slash command to execute.' }
        },
        perform: async (agent, command) => {
            const res = await runServerSlashCommand(agent.bot, command);
            if (agent) agent._horizonLastSkillResult = makeSkillResult(res);
            return res?.message || '';
        }
    },
    {
        name: '!moveAwayFromPlayer',
        description: 'Safely step back a given number of blocks away from a player without falling into hazards.',
        params: {
            'player_name': { type: 'string', description: 'Player name to step away from.' },
            'distance': { type: 'int', description: 'Distance in blocks.', domain: [1, 33] }
        },
        perform: runAsAction(async (agent, player_name, distance) => {
            const res = await horizonSkills.moveAwayFromPlayerSafe(agent.bot, player_name, distance);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!searchEntitySafe',
        description: 'Safely locate and approach the nearest mob of a given type without provoking it.',
        params: {
            'mob_name': { type: 'string', description: 'Vanilla mob type (e.g. piglin, enderman, zombie).' },
            'range': { type: 'int', description: 'Search radius.', domain: [8, 513] }
        },
        perform: runAsAction(async (agent, mob_name, range) => {
            const r = range || 256;
            agent._horizonLastSearch = { kind: 'entity', target: mob_name, range: r };
            const res = await horizonSkills.searchEntitySafe(agent.bot, mob_name, r, false);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!searchNextTarget',
        description: 'Search for the next nearest mob or block from the previous search query.',
        params: {},
        perform: runAsAction(async (agent) => {
            const prev = agent._horizonLastSearch;
            if (!prev) {
                skills.log(agent.bot, 'Сначала напиши, кого или что искать (например: «найди пиглина»).');
                return false;
            }
            const res = prev.kind === 'entity'
                ? await horizonSkills.searchEntitySafe(agent.bot, prev.target, prev.range || 256, true)
                : await horizonSkills.searchBlockSafe(agent.bot, prev.target, prev.range || 64, true);
            if (prev.kind === 'block') {
                agent._horizonLastBlockedTarget = res?.blockedTarget || null;
                agent._horizonLastFoundBlock = res?.foundBlock || null;
            }
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!buildBridge',
        description: 'Build a bridge forward across water, lava, or gaps using blocks from inventory.',
        params: {
            'length': { type: 'int', description: 'Bridge length in blocks.', domain: [1, 33] }
        },
        perform: runAsAction(async (agent, length) => {
            const res = await horizonSkills.buildBridge(agent.bot, length || 12);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!lightUpArea',
        description: 'Place torches around the bot to light up the area or cave.',
        params: {
            'radius': { type: 'int', description: 'Radius in blocks.', domain: [4, 33] }
        },
        perform: runAsAction(async (agent, radius) => {
            const res = await horizonSkills.lightUpArea(agent.bot, radius || 16);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!harvestAndReplant',
        description: 'Harvest mature crops nearby and replant seeds automatically.',
        params: {
            'radius': { type: 'int', description: 'Search radius in blocks.', domain: [4, 33] }
        },
        perform: runAsAction(async (agent, radius) => {
            const res = await horizonSkills.harvestAndReplant(agent.bot, radius || 16);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!breedAnimals',
        description: 'Feed and breed nearby farm animals with matching food/seeds.',
        params: {
            'animal': { type: 'string', description: 'Animal name or all.' },
            'radius': { type: 'int', description: 'Search radius in blocks.', domain: [4, 33] }
        },
        perform: runAsAction(async (agent, animal, radius) => {
            const res = await horizonSkills.breedAnimals(agent.bot, animal || 'all', radius || 20);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!gatherFoodAndDeliver',
        description: 'Hunt animals for meat, cook if a furnace is nearby, and deliver food to the player.',
        params: {
            'player_name': { type: 'string', description: 'Player to deliver food to.' },
            'count': { type: 'int', description: 'Target amount of food.', domain: [1, 33] }
        },
        perform: runAsAction(async (agent, player_name, count) => {
            const res = await horizonSkills.gatherFoodAndDeliver(agent.bot, player_name, count || 6);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!sealHazards',
        description: 'Plug nearby lava or water source blocks using building blocks.',
        params: {
            'radius': { type: 'int', description: 'Search radius in blocks.', domain: [3, 17] }
        },
        perform: runAsAction(async (agent, radius) => {
            const res = await horizonSkills.sealHazards(agent.bot, radius || 8);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!mineToY',
        description: 'Safely mine a staircase to a target Y level.',
        params: {
            'target_y': { type: 'int', description: 'Target Y coordinate.', domain: [-59, 251] }
        },
        perform: runAsAction(async (agent, target_y) => {
            const sender = agent._horizonLastSender || agent.last_sender || null;
            const res = await horizonSkills.mineToTargetY(agent.bot, target_y, sender);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!fishSmart',
        description: 'Go to nearby water, equip or craft a fishing rod, and catch fish.',
        params: {
            'count': { type: 'int', description: 'Number of fish to catch.', domain: [1, 33] }
        },
        perform: runAsAction(async (agent, count) => {
            const res = await horizonSkills.fishSmart(agent.bot, count || 5);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!farmMobs',
        description: 'Farm nearby hostile mobs for drops and XP while healing when needed.',
        params: {
            'radius': { type: 'int', description: 'Search radius in blocks.', domain: [6, 65] },
            'max_kills': { type: 'int', description: 'Maximum kills in one run.', domain: [1, 33] }
        },
        perform: runAsAction(async (agent, radius, max_kills) => {
            const res = await horizonSkills.farmMobs(agent.bot, radius || 24, max_kills || 12);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!craftGearSet',
        description: 'Craft and equip a full armor set or tool set using the best available material.',
        params: {
            'kind': { type: 'string', description: 'armor or tools.' },
            'material': { type: 'string', description: 'Optional material (diamond, iron, etc.) or empty string.' }
        },
        perform: runAsAction(async (agent, kind, material) => {
            const sender = agent._horizonLastSender || agent.last_sender || null;
            const res = await horizonSkills.craftGearSet(agent.bot, kind || 'armor', material || null, sender);
            return finishHorizonSkill(agent, res);
        }, false, 10)
    },
    {
        name: '!unequipArmor',
        description: 'Unequip all worn armor back into inventory.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.unequipArmor(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!takeAllFromChest',
        description: 'Withdraw all items from the nearest chest or barrel.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.takeAllFromChest(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!healSelf',
        description: 'Heal by eating best food or using a healing potion.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.healSelf(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!digBlockAt',
        description: 'Dig the specific block at exact coordinates (e.g. target pointed by player gaze).',
        params: {
            'x': { type: 'int', description: 'Block X.' },
            'y': { type: 'int', description: 'Block Y.' },
            'z': { type: 'int', description: 'Block Z.' }
        },
        perform: runAsAction(async (agent, x, y, z) => {
            const pos = new Vec3(Math.floor(x), Math.floor(y), Math.floor(z));
            const blk = agent.bot.blockAt?.(pos);
            if (!blk || blk.name === 'air' || blk.name === 'cave_air') {
                return finishHorizonSkill(agent, { ok: false, message: 'В этой точке уже воздух.' });
            }
            const dist = agent.bot.entity?.position?.offset?.(0, 1.62, 0)?.distanceTo?.(new Vec3(pos.x + 0.5, pos.y + 0.5, pos.z + 0.5)) ?? 0;
            if (dist > 4.4) {
                await horizonSkills.walkToNear(agent.bot, pos, 2.5, 8000);
            }
            const ok = await horizonSkills.safeFastDig(agent.bot, pos, { equipForBlock: horizonSkills.equipBestToolForBlock }); await horizonSkills.returnToOwnerAfterTask?.(agent).catch(() => {});
            return finishHorizonSkill(agent, {
                ok,
                pos,
                message: ok ? `Сломал ${blk.name} на [${pos.x}, ${pos.y}, ${pos.z}].` : `Не удалось сломать ${blk.name} на [${pos.x}, ${pos.y}, ${pos.z}].`,
            });
        })
    },
    {
        name: '!chopTreeAt',
        description: 'Chop the whole tree trunk anchored at coordinates (pointed by player gaze).',
        params: {
            'x': { type: 'int', description: 'Trunk X.' },
            'y': { type: 'int', description: 'Trunk Y.' },
            'z': { type: 'int', description: 'Trunk Z.' }
        },
        perform: runAsAction(async (agent, x, y, z) => {
            const res = await horizonSkills.chopTreeAtPos(agent.bot, { x, y, z }); await horizonSkills.returnToOwnerAfterTask?.(agent).catch(() => {});
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!excavateVeinAt',
        description: 'Excavate the ore vein anchored at coordinates (pointed by player gaze).',
        params: {
            'x': { type: 'int', description: 'Ore X.' },
            'y': { type: 'int', description: 'Ore Y.' },
            'z': { type: 'int', description: 'Ore Z.' }
        },
        perform: runAsAction(async (agent, x, y, z) => {
            const res = await horizonSkills.excavateVeinAtPos(agent.bot, { x, y, z }); await horizonSkills.returnToOwnerAfterTask?.(agent).catch(() => {});
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!dropTrash',
        description: 'Drop only junk blocks from inventory while protecting swords, tools, armor, food and valuables.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.dropAllTrashFromInventory(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!chopTreesAround',
        description: 'Chop trees in a medium radius around the player.',
        params: {
            'player_name': { type: 'string', description: 'Center player name.' },
            'radius': { type: 'int', description: 'Search radius in blocks.', domain: [4, 32, '[]'] },
            'count': { type: 'int', description: 'Target log count.', domain: [1, 128, '[]'] }
        },
        perform: runAsAction(async (agent, player_name, radius, count) => {
            const res = await horizonSkills.chopTreesAroundPlayer(agent.bot, player_name, radius, count);
            await horizonSkills.returnToOwnerAfterTask?.(agent).catch(() => {});
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!destroyEndCrystal',
        description: 'Safely destroy an End Crystal from afar (>= 9 blocks) using a bow or crossbow.',
        params: {
            'max_range': { type: 'int', description: 'Max search distance.', domain: [10, 96, '[]'] }
        },
        perform: runAsAction(async (agent, max_range) => {
            const res = await horizonSkills.destroyEndCrystalSafe(agent.bot, max_range);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!clearFoliage',
        description: 'Clear grass, flowers, bushes and leaf litter around the player without wasting tool durability.',
        params: {
            'player_name': { type: 'string', description: 'Center player name.' },
            'radius': { type: 'int', description: 'Radius in blocks.', domain: [2, 20, '[]'] }
        },
        perform: runAsAction(async (agent, player_name, radius) => {
            const res = await horizonSkills.clearFoliageAround(agent.bot, player_name, radius);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!performGesture',
        description: 'Perform a quick physical gesture: jump N times, crouch N times, or look at player.',
        params: {
            'kind': { type: 'string', description: 'jump | crouch | look' },
            'count': { type: 'int', description: 'Repeat count.', domain: [1, 10, '[]'] },
            'player_name': { type: 'string', description: 'Player to look at.' }
        },
        perform: runAsAction(async (agent, kind, count, player_name) => {
            const res = await horizonSkills.performPhysicalGesture(agent.bot, kind, count, player_name);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!mountBoat',
        description: 'Mount nearest 2-seat boat or minecart (refuses 1-seat chest boats).',
        params: {
            'owner_name': { type: 'string', description: 'Owner player name.' },
            'prefer_minecart': { type: 'boolean', description: 'True to mount a minecart instead of a boat.' }
        },
        perform: runAsAction(async (agent, owner_name, prefer_minecart) => {
            const res = await horizonSkills.mountBoatSmart(agent.bot, owner_name, { preferMinecart: Boolean(prefer_minecart) });
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!dismountBoat',
        description: 'Safely dismount boat or minecart via 1.21.6 player_input sneak.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.dismountBoatSmart(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!pickupBoat',
        description: 'Break and collect an empty boat when owner is > 1.5 blocks away.',
        params: {
            'owner_name': { type: 'string', description: 'Owner player name.' }
        },
        perform: runAsAction(async (agent, owner_name) => {
            const res = await horizonSkills.pickupBoatSmart(agent.bot, owner_name);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!sailBoat',
        description: 'Drive a boat to a structure, nearest island/shore, player, coordinates, or direction with obstacle avoidance.',
        params: {
            'mode': { type: 'string', description: 'structure, island, direction, player, or coords.' },
            'target': { type: 'string', description: 'Structure ID, direction (forward/backward/left/right/north/south/east/west/look), player name, or x,z.' },
            'owner_name': { type: 'string', description: 'Owner player name.' },
            'distance': { type: 'int', description: 'Optional travel distance in blocks for direction mode.' }
        },
        perform: runAsAction(async (agent, mode, target, owner_name, distance) => {
            const res = await horizonSkills.sailBoatSmart(agent.bot, mode, target, {
                ownerName: owner_name,
                distance: Number(distance) || 0,
            });
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!sleepWithOwner',
        description: 'Synchronously sleep in a free or portable bed in Overworld.',
        params: {
            'owner_name': { type: 'string', description: 'Owner player name.' }
        },
        perform: runAsAction(async (agent, owner_name) => {
            const res = await horizonSkills.sleepWithOwnerSmart(agent.bot, owner_name);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!setStealthMode',
        description: 'Enable or disable stealth crouch mode.',
        params: {
            'enabled': { type: 'boolean', description: 'True to enable stealth.' }
        },
        perform: runAsAction(async (agent, enabled) => {
            if (!enabled && agent.bot) agent.bot._horizonStealthManualOff = true;
            else if (enabled && agent.bot) agent.bot._horizonStealthManualOff = false;
            const res = horizonSkills.setStealthMode(agent.bot, Boolean(enabled));
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!smithNetherite',
        description: 'Upgrade diamond gear to netherite at a 4-slot smithing table with last-template protection.',
        params: {
            'target_filter': { type: 'string', description: 'Target item/category or all.' }
        },
        perform: runAsAction(async (agent, target_filter) => {
            const res = await horizonSkills.smithNetheriteSmart(agent.bot, target_filter || null);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!repairAtAnvil',
        description: 'Repair damaged gear at anvil/chipped_anvil/damaged_anvil.',
        params: {
            'target_filter': { type: 'string', description: 'Target item/category or empty.' }
        },
        perform: runAsAction(async (agent, target_filter) => {
            const res = await horizonSkills.repairAtAnvilSmart(agent.bot, target_filter || null);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!enchantGear',
        description: 'Enchant unenchanted gear at an enchanting table using lapis.',
        params: {
            'target_filter': { type: 'string', description: 'Target item/category or empty.' }
        },
        perform: runAsAction(async (agent, target_filter) => {
            const res = await horizonSkills.enchantGearSmart(agent.bot, target_filter || null);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!sortChests',
        description: 'Sort nearby chests by category (handles double chests, blocked chests, item frames).',
        params: {
            'radius': { type: 'int', description: 'Search radius.', domain: [4, 40, '[]'] },
            'mode': { type: 'string', description: 'Optional: "all", "nearest", or "nearest_group".', optional: true }
        },
        perform: runAsAction(async (agent, radius, mode) => {
            const res = await horizonSkills.sortChestsSmart(agent.bot, radius || 20, mode || 'all');
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!loadFurnaces',
        description: 'Route ores/food/stone to blast_furnace/smoker/furnace and load optimal fuel.',
        params: {
            'radius': { type: 'int', description: 'Search radius.', domain: [4, 40, '[]'] }
        },
        perform: runAsAction(async (agent, radius) => {
            const res = await horizonSkills.loadFurnacesSmart(agent.bot, radius || 20);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!progressToTier',
        description: 'Auto-progress gear wood -> stone -> iron -> diamond (optionally for two).',
        params: {
            'tier': { type: 'string', description: 'wood | stone | iron | diamond' },
            'for_two': { type: 'boolean', description: 'Craft and deliver 2nd set to owner.' },
            'owner_name': { type: 'string', description: 'Owner name.' }
        },
        perform: runAsAction(async (agent, tier, for_two, owner_name) => {
            const res = await horizonSkills.progressToTierSmart(agent.bot, tier, Boolean(for_two), owner_name);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!flattenArea',
        description: 'Flatten natural terrain in a WxL area without breaking player structures.',
        params: {
            'width': { type: 'int', description: 'Width.', domain: [2, 25] },
            'length': { type: 'int', description: 'Length.', domain: [2, 25] },
            'fill_only': { type: 'boolean', description: 'Only fill holes without digging.', optional: true }
        },
        perform: runAsAction(async (agent, width, length, fill_only = false) => {
            const res = await horizonSkills.flattenAreaSmart(agent.bot, width, length, Boolean(fill_only));
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!buildWheatFarm9x9',
        description: 'Build a 9x9 wheat farm with center water without jumping on farmland.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.buildWheatFarm9x9Smart(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!buildNetherPortal',
        description: 'Clear 4x5 contour, place 10 obsidian, step back >= 2 blocks and ignite portal.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.buildNetherPortalSmart(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!tradeVillager',
        description: 'Inspect or trade with nearby villagers (skips babies, nitwits, disabled trades).',
        params: {
            'mode': { type: 'string', description: 'inspect | emeralds | buy' },
            'target_item': { type: 'string', description: 'Item to buy when mode=buy.' },
            'max_trades': { type: 'int', description: 'Max trades.', domain: [1, 64, '[]'] }
        },
        perform: runAsAction(async (agent, mode, target_item, max_trades) => {
            const res = await horizonSkills.tradeWithVillagerSmart(agent.bot, mode, target_item || null, max_trades || 8);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!barterPiglins',
        description: 'Barter gold ingots one by one with adult piglins (ignoring piglin_brute and own gold drops).',
        params: {
            'gold_count': { type: 'int', description: 'Gold ingots to barter.', domain: [1, 64, '[]'] }
        },
        perform: runAsAction(async (agent, gold_count) => {
            const res = await horizonSkills.barterWithPiglinsSmart(agent.bot, gold_count || 8);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!brewPotion',
        description: 'Brew a potion at a brewing stand (20.5s non-blocking timer, modifier compatibility check).',
        params: {
            'potion_type': { type: 'string', description: 'fire_resistance | strength | healing | night_vision | swiftness | regeneration' },
            'modifier': { type: 'string', description: 'Optional: redstone | glowstone_dust | gunpowder | empty' }
        },
        perform: runAsAction(async (agent, potion_type, modifier) => {
            const res = await horizonSkills.brewPotionSmart(agent.bot, potion_type, { modifier: modifier || null });
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!useShulker',
        description: 'Place, deposit to, or withdraw from a mobile shulker box with safe placement and guaranteed pickup.',
        params: {
            'mode': { type: 'string', description: 'deposit | withdraw | place' },
            'item_filter': { type: 'string', description: 'Item filter for withdraw or empty.' }
        },
        perform: runAsAction(async (agent, mode, item_filter) => {
            const res = await horizonSkills.useShulkerBackpackSmart(agent.bot, mode || 'deposit', item_filter || null);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!fightDragon',
        description: 'Engage the Ender Dragon with End-safe dodging, crystal switching, and perched melee.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.fightDragonSmart(agent.bot, { continuous: true });
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!bridgeEndIsland',
        description: 'Bridge to another End island by sneaking, throwing an ender pearl, or teleporting to distant owner.',
        params: {
            'owner': { type: 'string', description: 'Owner player name.', optional: true }
        },
        perform: runAsAction(async (agent, owner = '') => {
            const res = await horizonSkills.bridgeToEndIslandSmart(agent.bot, owner || null);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!defendRaid',
        description: 'Defend village from raid with Evoker/Vex priority, fangs dodge, and wall-ignoring Vex attack.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.defendRaidSmart(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!farmXP',
        description: 'Farm XP at a mob farm using Sweeping Edge without jumping and dropping farm trash.',
        params: {},
        perform: runAsAction(async (agent) => {
            const res = await horizonSkills.farmXpSmart(agent.bot);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!mendGear',
        description: 'Mend a Mending-enchanted item in off-hand at an XP farm with guaranteed off-hand/armor restore.',
        params: {
            'target_filter': { type: 'string', description: 'Item/category to mend or empty.' }
        },
        perform: runAsAction(async (agent, target_filter) => {
            const res = await horizonSkills.mendGearWithXpSmart(agent.bot, target_filter || null);
            return finishHorizonSkill(agent, res);
        })
    },
    {
        name: '!repairSelfGear',
        description: 'Repair bot own armor/weapon/tool using XP bottles (for Mending) or console /item replace (with OP), fallback anvil.',
        params: {
            'target_filter': { type: 'string', description: 'all | armor | sword | helmet | chestplate | leggings | boots | pickaxe | axe | bow | shield' }
        },
        perform: runAsAction(async (agent, target_filter) => {
            const res = await horizonSkills.repairSelfGearSmart(agent.bot, target_filter || 'all');
            return finishHorizonSkill(agent, res);
        })
    },
];
