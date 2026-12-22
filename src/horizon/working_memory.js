// Рабочая память сессии (WorkingMemory) и резолвер контекстных ссылок (Coreference) для Horizon:
// - кольцевой буфер на 15 последних интеракций на агента
// - фокус внимания: последняя конечная задача, добытый/скрафченный предмет, игрок, сундук, печь, найденные координаты
// - разрешение местоимений и ссылок («ещё столько же», «ещё 5», «скинь ему», «иди туда», «сложи туда», «переплавь то, что добыл»)

import { ruLabel } from './mc_ru_dict.js';

export const WORKING_MEMORY_CAPACITY = 15;

export class WorkingMemory {
    constructor(capacity = WORKING_MEMORY_CAPACITY) {
        this.capacity = Math.max(1, Number(capacity) || WORKING_MEMORY_CAPACITY);
        this.entries = [];
        this.focus = {
            lastFiniteAction: null,
            lastMinedBlock: null,
            lastMinedDrop: null,
            lastCraftedItem: null,
            lastMentionedPlayer: null,
            lastChestPos: null,
            lastFurnacePos: null,
            lastFoundPos: null,
        };
    }

    clear() {
        this.entries = [];
        this.focus = {
            lastFiniteAction: null,
            lastMinedBlock: null,
            lastMinedDrop: null,
            lastCraftedItem: null,
            lastMentionedPlayer: null,
            lastChestPos: null,
            lastFurnacePos: null,
            lastFoundPos: null,
        };
    }

    updateFocus(patch = {}) {
        if (!patch || typeof patch !== 'object') return;
        for (const key of Object.keys(this.focus)) {
            if (patch[key] !== undefined && patch[key] !== null) {
                if (key === 'lastFoundPos' || key === 'lastChestPos' || key === 'lastFurnacePos') {
                    const p = patch[key];
                    if (p && p.x != null && p.z != null) {
                        this.focus[key] = {
                            x: Math.round(Number(p.x)),
                            y: Math.round(Number(p.y ?? 64)),
                            z: Math.round(Number(p.z)),
                        };
                    }
                } else if (key === 'lastFiniteAction') {
                    this.focus[key] = { ...patch[key] };
                } else {
                    this.focus[key] = patch[key];
                }
            }
        }
    }

    record(entry = {}) {
        const rec = {
            ts: entry.ts ?? Date.now(),
            sender: entry.sender || null,
            rawText: entry.rawText ? String(entry.rawText).slice(0, 200) : '',
            actionType: entry.actionType || null,
            cmd: entry.cmd || null,
            item: entry.item || null,
            block: entry.block || null,
            count: entry.count ?? null,
            targetPlayer: entry.targetPlayer || null,
            targetPos: entry.targetPos || null,
            skillCode: entry.skillCode || null,
            ok: entry.ok !== false,
        };

        this.entries.push(rec);
        while (this.entries.length > this.capacity) {
            this.entries.shift();
        }

        if (rec.targetPlayer) {
            this.focus.lastMentionedPlayer = rec.targetPlayer;
        }
        if (rec.targetPos && rec.targetPos.x != null) {
            this.updateFocus({ lastFoundPos: rec.targetPos });
        }
        if (rec.actionType === 'collectSmart' || rec.actionType === 'collectAndDeliver' || rec.actionType === 'collectAndStore') {
            if (rec.block) this.focus.lastMinedBlock = rec.block;
            if (rec.item) this.focus.lastMinedDrop = rec.item;
        }
        if (rec.actionType === 'craftSmart' || rec.actionType === 'craftSmartForce' || rec.actionType === 'waitPickupAndCraft') {
            if (rec.item) this.focus.lastCraftedItem = rec.item;
        }
        if (entry.finiteAction && rec.ok) {
            this.updateFocus({ lastFiniteAction: entry.finiteAction });
        }
        return rec;
    }

    getRecent(limit = WORKING_MEMORY_CAPACITY) {
        return this.entries.slice(-Math.max(1, Number(limit) || WORKING_MEMORY_CAPACITY));
    }
}

export function getWorkingMemory(agentOrBot) {
    if (!agentOrBot) return new WorkingMemory();
    if (!(agentOrBot._horizonWorkingMemory instanceof WorkingMemory)) {
        agentOrBot._horizonWorkingMemory = new WorkingMemory();
    }
    if (agentOrBot.bot && !(agentOrBot.bot._horizonWorkingMemory instanceof WorkingMemory)) {
        agentOrBot.bot._horizonWorkingMemory = agentOrBot._horizonWorkingMemory;
    }
    return agentOrBot._horizonWorkingMemory;
}

function normText(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[^\p{L}\p{N}_:\s-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

const COREF_NUM_WORDS = {
    один: 1, одна: 1, одну: 1, два: 2, две: 2, пару: 2, три: 3, четыре: 4, пять: 5,
    шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, двенадцать: 12,
    пятнадцать: 15, шестнадцать: 16, двадцать: 20, немного: 8, полстака: 32, стак: 64,
};

function parseAdditionalCount(norm) {
    const mStack = norm.match(/(\d+)\s*стак/u);
    if (mStack) return Math.max(1, Math.min(640, Number(mStack[1]) * 64));
    const mNum = norm.match(/\b(\d{1,3})\b/u);
    if (mNum) return Math.max(1, Math.min(640, Number(mNum[1])));
    for (const w of norm.split(' ')) {
        if (COREF_NUM_WORDS[w] != null) return COREF_NUM_WORDS[w];
    }
    return null;
}

function cloneFiniteActionWithCount(baseAction, newCount = null, currentSender = null) {
    if (!baseAction) return null;
    const count = newCount != null ? newCount : (baseAction.count ?? 1);
    const cloned = { ...baseAction, count };
    if (currentSender && cloned.sender) {
        cloned.sender = currentSender;
    }
    if (cloned.type === 'collectSmart') {
        cloned.ack = `Принял! Добываю ещё ${ruLabel(cloned.block)} (${count} шт.).`;
    } else if (cloned.type === 'collectAndDeliver') {
        cloned.ack = `Принял! Добываю ещё ${ruLabel(cloned.block)} (${count} шт.) и несу ${cloned.sender || 'тебе'}.`;
    } else if (cloned.type === 'collectAndStore') {
        cloned.ack = `Принял! Добываю ещё ${ruLabel(cloned.block)} (${count} шт.) и кладу в сундук.`;
    } else if (cloned.type === 'craftSmart' || cloned.type === 'craftSmartForce') {
        cloned.count = Math.max(1, Math.min(256, cloned.count));
        cloned.ack = `Крафчу ещё ${ruLabel(cloned.item || cloned.itemName)} (x${cloned.count}).`;
    }
    return cloned;
}

function resolveTargetPlayerForPronoun(focus, sender, bot) {
    const botName = bot?.username || 'HorizonBot';
    if (focus?.lastMentionedPlayer && focus.lastMentionedPlayer !== botName) {
        return focus.lastMentionedPlayer;
    }
    const others = Object.keys(bot?.players || {}).filter(
        name => name && name !== botName && name !== sender
    );
    if (others.length === 1) {
        return others[0];
    }
    return null;
}

/**
 * Разрешает контекстные ссылки («ещё столько же», «скинь ему», «иди туда», «переплавь то, что добыл»).
 * Возвращает:
 * - { mode: 'actions', actions } — готовые действия роутера
 * - { mode: 'rewrite', text } — переписанный текст с подставленным именем/предметом для дальнейшего разбора
 * - null — ссылка не обнаружена, парсим как обычно
 */
export function resolveCoreference(rawText, sender, workingMem, bot = null) {
    const norm = normText(rawText);
    if (!norm) return null;
    const focus = workingMem?.focus || {};

    // 1. Повтор («ещё столько же», «повтори», «сделай ещё раз») и «ещё N»
    if (/^(?:еще\s+столько\s+же|столько\s+же|повтори(?:\s+последнее|\s+команду)?|сделай\s+еще\s+раз|еще\s+раз|сделай\s+так\s+же|опять)$/u.test(norm)) {
        const cloned = cloneFiniteActionWithCount(focus.lastFiniteAction, null, sender);
        if (!cloned) {
            return {
                mode: 'actions',
                actions: [{ type: 'reply', text: 'Пока нечего повторять — сначала дай конкретную задачу.' }],
            };
        }
        return { mode: 'actions', actions: [cloned] };
    }

    if (/^(?:(?:сделай|добудь|наруби|накопай|скрафти)\s+)?еще\s+(?:\d{1,3}|один|одна|одну|два|две|пару|три|четыре|пять|шесть|семь|восемь|девять|десять|двенадцать|пятнадцать|шестнадцать|двадцать|полстака|стак|немного|\d+\s*стак\p{L}*)(?:\s*(?:шт|штук|штуки|блок\p{L}*))?$/u.test(norm)) {
        const n = parseAdditionalCount(norm);
        if (n != null) {
            const cloned = cloneFiniteActionWithCount(focus.lastFiniteAction, n, sender);
            if (!cloned) {
                return {
                    mode: 'actions',
                    actions: [{ type: 'reply', text: 'Не помню прошлую задачу — уточни, что именно нужно добыть или сделать.' }],
                };
            }
            return { mode: 'actions', actions: [cloned] };
        }
    }

    // 2. Пространственные ссылки («иди туда», «сложи туда»)
    if (/^(?:иди|беги|подойди|сбегай|пройди|вернись)\s+туда$/u.test(norm)) {
        const pos = focus.lastFoundPos;
        if (!pos) {
            return {
                mode: 'actions',
                actions: [{ type: 'reply', text: 'Куда именно идти? В памяти пока нет найденных координат.' }],
            };
        }
        return {
            mode: 'actions',
            actions: [{
                type: 'command',
                cmd: `!goToCoordinates(${pos.x}, ${pos.y}, ${pos.z}, 2)`,
                ack: `Иду туда: [${pos.x}, ${pos.y}, ${pos.z}].`,
            }],
        };
    }

    if (/^(?:сложи|положи|убери|загрузи|скинь\s+в\s+сундук)\s+туда$/u.test(norm) || /^(?:сложи|положи)\s+все\s+туда$/u.test(norm)) {
        const chestPos = focus.lastChestPos;
        if (!chestPos) {
            return {
                mode: 'actions',
                actions: [{ type: 'reply', text: 'Не помню нужный сундук — сначала открой или найди сундук.' }],
            };
        }
        return {
            mode: 'actions',
            actions: [{
                type: 'gazeDeposit',
                pos: { ...chestPos },
                ack: `Иду к сундуку [${chestPos.x}, ${chestPos.y}, ${chestPos.z}] и складываю ресурсы.`,
            }],
        };
    }

    // 3. Предметные ссылки («переплавь то, что добыл», «скинь то, что добыл/скрафтил»)
    if (/(?:переплав|пожар|расплав)\p{L}*\s+(?:то\s+что\s+)?(?:добыл|накопал|добытое|это)/u.test(norm)) {
        const item = focus.lastMinedDrop || focus.lastMinedBlock;
        if (!item) {
            return {
                mode: 'actions',
                actions: [{ type: 'reply', text: 'Я ещё ничего не добывал, нечего переплавлять.' }],
            };
        }
        const rawMap = { iron_ore: 'raw_iron', deepslate_iron_ore: 'raw_iron', gold_ore: 'raw_gold', deepslate_gold_ore: 'raw_gold', copper_ore: 'raw_copper', deepslate_copper_ore: 'raw_copper' };
        let smeltable = rawMap[item] || item;
        if (smeltable === 'log' || smeltable === 'wood') {
            const concreteLog = (bot?.inventory?.items?.() || []).find(i => i?.name?.endsWith('_log'));
            smeltable = concreteLog?.name || 'oak_log';
        }
        if (/^(?:raw_|iron|gold|copper)/.test(smeltable) && !['iron_ingot', 'gold_ingot', 'copper_ingot'].includes(smeltable)) {
            return {
                mode: 'actions',
                actions: [{ type: 'command', cmd: '!smeltAll', ack: `Переплавляю добытую руду (${ruLabel(smeltable)}).` }],
            };
        }
        return {
            mode: 'actions',
            actions: [{ type: 'command', cmd: `!smeltItem("${smeltable}", 8)`, ack: `Переплавляю: ${ruLabel(smeltable)}.` }],
        };
    }

    if (/(?:скин|отдай|дай|переда|выкин)\p{L}*\s+(?:то\s+что\s+)?(?:добыл|накопал|добытое|скрафтил|создал|сделал)/u.test(norm)) {
        const wantsCrafted = /скрафтил|создал|сделал/u.test(norm);
        const item = wantsCrafted
            ? (focus.lastCraftedItem || focus.lastMinedDrop || focus.lastMinedBlock)
            : (focus.lastMinedDrop || focus.lastMinedBlock || focus.lastCraftedItem);
        if (!item) {
            return {
                mode: 'actions',
                actions: [{ type: 'reply', text: 'В памяти пока нет добытых или скрафченных предметов для передачи.' }],
            };
        }
        return {
            mode: 'actions',
            actions: [{
                type: 'command',
                cmd: `!giveSafe("${String(sender || '').replace(/["\\]/g, '')}", "${String(item || '').replace(/["\\]/g, '')}", -1)`,
                ack: `Передаю тебе ${ruLabel(item)}.`,
            }],
        };
    }

    // 4. Местоимения игроков («скинь ему», «иди к нему», «охраняй его», «тп к ней»)
    const playerPronounRe = /(?:^|\s)(?:ему|ей|к\s+нему|к\s+ней|за\s+ним|за\s+ней|от\s+него|от\s+нее|у\s+него|у\s+нее|его|ее)(?=\s|$)/u;
    if (playerPronounRe.test(norm) && !/добудь|выкопай|сломай|поставь|убей|бей|атакуй|ударь|переплав|открой/u.test(norm)) {
        const target = resolveTargetPlayerForPronoun(focus, sender, bot);
        if (!target) {
            return {
                mode: 'actions',
                actions: [{ type: 'reply', text: 'Уточни, кому именно передать или к кому идти — в памяти пока нет игрока.' }],
            };
        }
        const rewritten = String(rawText)
            .replace(/(?<=^|\s)к\s+(?:нему|ней)(?=$|\s|[.,!?])/giu, `к ${target}`)
            .replace(/(?<=^|\s)за\s+(?:ним|ней)(?=$|\s|[.,!?])/giu, `за ${target}`)
            .replace(/(?<=^|\s)от\s+(?:него|не[её])(?=$|\s|[.,!?])/giu, `от ${target}`)
            .replace(/(?<=^|\s)у\s+(?:него|не[её])(?=$|\s|[.,!?])/giu, `у ${target}`)
            .replace(/(?<=^|\s)(?:ему|ей|его|е[её])(?=$|\s|[.,!?])/giu, target);
        return { mode: 'rewrite', text: rewritten };
    }

    return null;
}
