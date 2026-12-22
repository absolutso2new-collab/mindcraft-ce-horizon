// Серверные команды (OP / консоль) для Horizon-бота (Mindcraft-CE):
// - выполнение любых слэш-команд Minecraft ("/tp", "/give", "/weather", "/gamemode", "/summon", "/locate", ...)
// - естественные русские команды телепортации ("тп меня к Нику", "тп фаст к нему", "телепортни")
// - русские ярлыки для популярных админ/OP-команд (время, погода, гейммод, эффекты, сохранение инвентаря)
// - определение отсутствия OP / отключённых читов по ответу сервера

import { resolveItemOrBlock, resolveMob, ruLabel, levenshtein } from './mc_ru_dict.js';
import { SKILL_CODES, makeSkillResult } from './skill_result.js';
import settings from '../agent/settings.js';

const ADMIN_LIFECYCLE_BLACKLIST = new Set([
    'stop', 'restart', 'ban', 'ban-ip', 'pardon', 'pardon-ip',
    'kick', 'op', 'deop', 'whitelist', 'save-off', 'save-all',
]);

const GIVE_ITEM_MAP = {
    iron: 'iron_ingot',
    gold: 'gold_ingot',
    copper: 'copper_ingot',
    log: 'oak_log',
    wood: 'oak_log',
    planks: 'oak_planks',
    sword: 'diamond_sword',
    pickaxe: 'diamond_pickaxe',
    axe: 'diamond_axe',
    shovel: 'diamond_shovel',
    hoe: 'diamond_hoe',
    helmet: 'diamond_helmet',
    chestplate: 'diamond_chestplate',
    leggings: 'diamond_leggings',
    boots: 'diamond_boots',
    armor: 'diamond_chestplate',
    food: 'cooked_beef',
    bed: 'red_bed',
    coal_ore: 'coal',
    ore: 'iron_ore',
};

const NO_OP_REGEX = /unknown or incomplete command|неизвестная или неполная команда|you do not have permission|permission|недостаточно прав|нет прав|cheats are not enabled|команды отключены|you must be an operator|необходимо быть оператором/i;

export function toVanillaGiveItemId(itemOrFamily) {
    const clean = String(itemOrFamily || '').replace(/^minecraft:/, '').trim();
    if (!clean) return 'stick';
    return GIVE_ITEM_MAP[clean] || clean;
}

export function getOtherOnlinePlayers(bot, excludeNames = []) {
    const excluded = new Set([bot?.username, ...excludeNames].filter(Boolean).map(s => String(s).toLowerCase()));
    return Object.keys(bot?.players || {}).filter(name => !excluded.has(name.toLowerCase()));
}

const RU_TO_LATIN_MAP = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh',
    з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
    п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
    ч: 'ch', ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function transliterateRuToLatin(text) {
    let out = '';
    for (const ch of String(text || '').toLowerCase()) {
        out += RU_TO_LATIN_MAP[ch] ?? ch;
    }
    return out;
}

function phoneticNorm(s) {
    return String(s || '')
        .toLowerCase()
        .replace(/shch/g, 'sh')
        .replace(/ph/g, 'f')
        .replace(/kh/g, 'h')
        .replace(/ts/g, 'c')
        .replace(/w/g, 'v')
        .replace(/c/g, 'k')
        .replace(/j/g, 'y')
        .replace(/[yu]/g, 'i')
        .replace(/[^a-z0-9_]/g, '');
}

/**
 * Находит онлайн-игрока по точному совпадению или русскому транслиту ("питупик" -> "pitypik").
 */
export function resolveOnlinePlayerName(rawToken, bot, excludeNames = []) {
    const clean = String(rawToken || '').trim();
    if (!clean) return null;
    const allPlayers = Object.keys(bot?.players || {});
    const excluded = new Set(excludeNames.filter(Boolean).map(s => String(s).toLowerCase()));
    const candidates = allPlayers.filter(p => !excluded.has(p.toLowerCase()));
    if (candidates.length === 0) return null;

    const cleanLower = clean.toLowerCase();
    const exact = candidates.find(p => p.toLowerCase() === cleanLower);
    if (exact) return exact;

    const latinized = transliterateRuToLatin(cleanLower);
    const normQuery = phoneticNorm(latinized);
    if (!normQuery) return null;

    let bestName = null;
    let bestScore = Infinity;

    for (const cand of candidates) {
        const candLower = cand.toLowerCase();
        const normCand = phoneticNorm(candLower);
        if (!normCand) continue;
        if (normCand === normQuery || candLower === latinized) {
            return cand;
        }
        if (normQuery.length >= 4 && normCand.startsWith(normQuery)) {
            return cand;
        }
        const maxDist = normCand.length >= 6 ? 3 : 2;
        const dist = Math.min(
            levenshtein(latinized, candLower),
            levenshtein(normQuery, normCand)
        );
        if (dist <= maxDist && dist < bestScore) {
            bestScore = dist;
            bestName = cand;
        }
    }

    return bestName;
}

function resolveTpTargetOrReply(rawTok, bot) {
    const resolved = resolveOnlinePlayerName(rawTok, bot);
    if (resolved) return { ok: true, name: resolved };
    if (/[а-яё]/i.test(rawTok)) {
        const online = getOtherOnlinePlayers(bot);
        return {
            ok: false,
            reply: {
                type: 'reply',
                text: online.length > 0
                    ? `Игрок «${rawTok}» не найден. Сейчас онлайн: ${online.join(', ')}.`
                    : `Игрок «${rawTok}» не найден среди игроков онлайн.`,
            },
        };
    }
    return { ok: true, name: rawTok };
}

/**
 * Отправляет любую слэш-команду в чат сервера и отслеживает отказ сервера по правам (OP).
 */
export async function runServerSlashCommand(bot, rawCommand, opts = {}) {
    const rawStr = String(rawCommand || '');
    if (/[\r\n\0]/.test(rawStr)) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.INVALID_ARGS, recoverable: false, message: 'Команда содержит недопустимые управляющие символы.' });
    }
    let cmd = rawStr.trim();
    if (!cmd) {
        return makeSkillResult({ ok: false, code: SKILL_CODES.INVALID_ARGS, recoverable: false, message: 'Пустая серверная команда.' });
    }
    if (!cmd.startsWith('/')) {
        cmd = `/${cmd}`;
    }
    const baseVerb = cmd.slice(1).split(/\s+/)[0].toLowerCase().replace(/^[a-z0-9_.-]+:/, '');
    const execRunMatch = baseVerb === 'execute' ? cmd.match(/\brun\s+\/?([^\s]+)/i) : null;
    const nestedVerb = execRunMatch ? execRunMatch[1].toLowerCase().replace(/^[a-z0-9_.-]+:/, '') : null;
    const blockedVerb = ADMIN_LIFECYCLE_BLACKLIST.has(baseVerb) ? baseVerb : (nestedVerb && ADMIN_LIFECYCLE_BLACKLIST.has(nestedVerb) ? nestedVerb : null);
    if (blockedVerb && !opts.allowAdminLifecycle && !settings.allow_admin_lifecycle_cmds) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NO_PERMISSION,
            recoverable: false,
            command: cmd,
            message: `Административная команда /${blockedVerb} заблокирована политикой безопасности Horizon.`,
        });
    }
    if (typeof bot?.chat !== 'function') {
        return makeSkillResult({ ok: false, code: SKILL_CODES.FAILED, command: cmd, message: 'Бот сейчас не подключён к серверу.' });
    }

    const listenMs = opts.listenMs ?? opts.timeoutMs ?? 700;
    let noOpMessage = null;
    let errorMessage = null;
    let serverReply = null;
    let serverReplyJson = null;
    let listener = null;
    let resolveWait = null;

    if (typeof bot.on === 'function' && listenMs > 0) {
        listener = (msg, _pos, jsonMsg) => {
            const text = String(msg || '').trim();
            const tr = String(jsonMsg?.translate || '');
            if (!text && !tr) return;
            // Игнорируем обычный чат игроков (<Nick> ...), чтобы слово «permission»/«нет прав» в чате не сбрасывало OP
            if (/^<[^>]+>\s/.test(text) || tr === 'chat.type.text') return;
            if (NO_OP_REGEX.test(text)) {
                noOpMessage = text;
                resolveWait?.();
            } else if (/^commands\.locate\.\w+\.not_found$/i.test(tr) || /^(?:Could not find|No player was found|Unknown item|Unknown block|Invalid|Expected|Incorrect|Не удалось найти|Игрок не найден|Неизвестн|Некорректн)/i.test(text)) {
                errorMessage = text || tr;
                resolveWait?.();
            } else if (/^commands\.locate\.\w+\.success$/i.test(tr) || /\[[-]?\d+,\s*~?[-\d]*,\s*[-]?\d+\]|located|ближайш|находится|teleported|телепортирован|gave|выдано/i.test(text)) {
                serverReply = text || tr;
                serverReplyJson = jsonMsg || null;
                resolveWait?.();
            }
        };
        bot.on('messagestr', listener);
    }

    try {
        bot.chat(cmd);
        if (listener && listenMs > 0) {
            await new Promise(resolve => {
                let done = false;
                const finish = () => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    resolve();
                };
                resolveWait = () => setTimeout(finish, 40);
                const timer = setTimeout(finish, listenMs);
            });
        }
    } finally {
        if (listener) {
            bot.removeListener?.('messagestr', listener);
            bot.off?.('messagestr', listener);
        }
    }

    if (noOpMessage) {
        bot._horizonHasOp = false;
        const botName = bot.username || 'HorizonBot';
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NO_PERMISSION,
            recoverable: false,
            noOp: true,
            command: cmd,
            message: `Сервер запретил команду (нет прав читов). В локальном мире (LAN) команды /op нет — открой мир для сети с «Использование читов: Вкл» (на обычном сервере: /op ${botName}).`,
        });
    }

    if (errorMessage) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            recoverable: true,
            command: cmd,
            serverReply: errorMessage,
            message: `Сервер отклонил команду: ${errorMessage}`,
        });
    }

    if (serverReply) {
        bot._horizonHasOp = true;
    }
    if (baseVerb === 'tp' || baseVerb === 'teleport' || (baseVerb === 'execute' && /\brun\s+(?:tp|teleport)\b/i.test(cmd))) {
        bot._lastTeleportAt = Date.now();
    }
    let locatedPos = null;
    if (serverReply || serverReplyJson) {
        let coordMatch = String(serverReply || '').match(/\[(-?\d+),\s*(~|-?\d+),\s*(-?\d+)\]/);
        if (!coordMatch && serverReplyJson) {
            try {
                const rawJson = JSON.stringify(serverReplyJson);
                coordMatch = rawJson.match(/\/tp\s+@s\s+(-?\d+)\s+(~|-?\d+)\s+(-?\d+)/) ||
                    rawJson.match(/\[(-?\d+),\s*(~|-?\d+),\s*(-?\d+)\]/);
            } catch { /* ignore */ }
        }
        if (coordMatch) {
            const lx = Number(coordMatch[1]);
            const ly = coordMatch[2] === '~'
                ? Math.round(Number(bot.entity?.position?.y ?? 64))
                : Number(coordMatch[2]);
            const lz = Number(coordMatch[3]);
            if (Number.isFinite(lx) && Number.isFinite(ly) && Number.isFinite(lz)) {
                locatedPos = { x: lx, y: ly, z: lz };
                bot._horizonLastLocatedPos = locatedPos;
                bot._horizonWorkingMemory?.updateFocus?.({ lastFoundPos: locatedPos });
            }
        }
    }
    return makeSkillResult({
        ok: true,
        code: SKILL_CODES.OK,
        command: cmd,
        serverReply,
        locatedPos,
        message: serverReply || opts.successMessage || `Выполнил команду: ${cmd}`,
    });
}

const RU_STRUCTURES = [
    [['деревн', 'село', 'village'], '#minecraft:village', 'деревню'],
    [['бастион', 'bastion'], 'minecraft:bastion_remnant', 'бастион'],
    [['адск', 'незер крепост', 'незер-крепост', 'крепость незер', 'фортресс', 'fortress'], 'minecraft:fortress', 'адскую крепость'],
    [['стронгхолд', 'портал в энд', 'портал энд', 'энд портал', 'эндер портал', 'крепость энда', 'эндер крепость', 'stronghold'], 'minecraft:stronghold', 'портал в энд (крепость энда)'],
    [['древн', 'варден', 'ancient'], 'minecraft:ancient_city', 'древний город'],
    [['особняк', 'mansion'], 'minecraft:mansion', 'лесной особняк'],
    [['испытан', 'чертог', 'trial'], 'minecraft:trial_chambers', 'дворец испытаний'],
    [['аванпост', 'разбойнич', 'outpost'], 'minecraft:pillager_outpost', 'аванпост разбойников'],
    [['пирамид', 'пустын', 'pyramid'], 'minecraft:desert_pyramid', 'пустынный храм'],
    [['джунгл'], 'minecraft:jungle_pyramid', 'храм джунглей'],
    [['троп', 'trail_ruins'], 'minecraft:trail_ruins', 'тропу руин'],
    [['подводные руин', 'подводных руин', 'океанск.*руин', 'ocean_ruin'], '#minecraft:ocean_ruin', 'подводные руины'],
    [['монумент', 'подводн', 'океанск', 'monument'], 'minecraft:monument', 'подводный монумент'],
    [['город энда', 'эндер город', 'end_city', 'end city'], 'minecraft:end_city', 'город энда'],
    [['хижин', 'ведьм', 'swamp_hut', 'witch'], 'minecraft:swamp_hut', 'хижину ведьмы'],
    [['иглу', 'igloo'], 'minecraft:igloo', 'иглу'],
    [['корабл', 'shipwreck'], '#minecraft:shipwreck', 'затонувший корабль'],
    [['разрушен', 'руин портал', 'ruined_portal'], '#minecraft:ruined_portal', 'разрушенный портал'],
    [['шахт', 'mineshaft'], '#minecraft:mineshaft', 'заброшенную шахту'],
    [['руин'], '#minecraft:ocean_ruin', 'подводные руины'],
];

/**
 * Распознаёт название постройки/структуры Minecraft по-русски или по-английски для `/locate structure`.
 */
export function resolveStructure(raw) {
    const low = String(raw || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
    if (!low) return null;
    for (const [keywords, id, label] of RU_STRUCTURES) {
        if (keywords.some(k => k.includes('.*') ? new RegExp(k, 'iu').test(low) : low.includes(k))) {
            return { id, label };
        }
    }
    return null;
}

/**
 * Распознаёт структуру, общий запрос («строение») или неоднозначность («портал», «крепость», «храм»).
 */
export function resolveStructureOrPrompt(raw) {
    const low = String(raw || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[^\p{L}\p{N}_\s-]/gu, ' ')
        .replace(/(?:^|\s)(?:ближайш\p{L}*|рядом|поблизости|какой|какое|какую|нибудь)(?=\s|$)/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!low) return null;

    const exact = resolveStructure(low);
    if (exact) {
        return { kind: 'exact', id: exact.id, label: exact.label };
    }

    if (/^(?:строен\p{L}*|постройк\p{L}*|структур\p{L}*|здан\p{L}*|данж\p{L}*|локац\p{L}*)$/u.test(low)) {
        return {
            kind: 'ask_which',
            prompt: 'Какое именно строение искать? Варианты: деревня, бастион, адская крепость, портал в энд, разрушенный портал, древний город, особняк, дворец испытаний, пирамида, монумент, город энда, шахта. Напиши название!',
        };
    }

    if (/(?:^|\s)портал\p{L}*/u.test(low)) {
        return {
            kind: 'disambiguate',
            options: [
                { id: 'minecraft:stronghold', label: 'портал в энд (крепость энда)', aliases: ['да', 'ага', 'угу', '1', 'энд', 'в энд', 'портал в энд', 'стронгхолд', 'крепость энда'] },
                { id: '#minecraft:ruined_portal', label: 'разрушенный портал', aliases: ['2', 'разрушен', 'руин', 'ад', 'в ад', 'незер'] },
            ],
            prompt: 'Не совсем понял: вы имели в виду «портал в энд (крепость энда)» или «разрушенный портал»? Напиши «да» / «в энд» или «разрушенный»!',
        };
    }

    if (/(?:^|\s)крепост\p{L}*/u.test(low)) {
        return {
            kind: 'disambiguate',
            options: [
                { id: 'minecraft:fortress', label: 'адскую крепость', aliases: ['да', 'ага', '1', 'ад', 'адск', 'незер', 'фортресс'] },
                { id: 'minecraft:stronghold', label: 'крепость энда (портал в энд)', aliases: ['2', 'энд', 'в энд', 'портал', 'стронгхолд'] },
            ],
            prompt: 'Не совсем понял: вы имели в виду «адскую крепость» или «крепость энда (портал в энд)»? Напиши «адскую» или «энда»!',
        };
    }

    if (/(?:^|\s)храм\p{L}*/u.test(low)) {
        return {
            kind: 'disambiguate',
            options: [
                { id: 'minecraft:desert_pyramid', label: 'пустынный храм', aliases: ['да', '1', 'пустын', 'пирамид'] },
                { id: 'minecraft:jungle_pyramid', label: 'храм джунглей', aliases: ['2', 'джунгл'] },
                { id: 'minecraft:monument', label: 'подводный монумент', aliases: ['3', 'подводн', 'океан', 'монумент'] },
            ],
            prompt: 'Не совсем понял: вы имели в виду «пустынный храм», «храм джунглей» или «подводный монумент»? Напиши вариант!',
        };
    }

    return null;
}

/**
 * Разбирает ответ пользователя на уточняющий диалог по строению или порталу.
 */
export function parseStructureClarification(rawText, pendingDialog) {
    const low = String(rawText || '').toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
    if (!low || !pendingDialog) return null;

    if (pendingDialog.kind === 'structure_choice') {
        const res = resolveStructureOrPrompt(low);
        if (!res) return null;
        if (res.kind === 'exact') {
            return {
                type: 'serverCmd',
                command: `/locate structure ${res.id}`,
                ack: `Ищу ${res.label} командой /locate.`,
            };
        }
        if (res.kind === 'disambiguate') {
            return {
                type: 'opDialog',
                dialog: { kind: 'structure_disambiguate', options: res.options },
                prompt: res.prompt,
            };
        }
        if (res.kind === 'ask_which') {
            return {
                type: 'opDialog',
                dialog: { kind: 'structure_choice' },
                prompt: res.prompt,
            };
        }
        return null;
    }

    if (pendingDialog.kind === 'structure_disambiguate' && Array.isArray(pendingDialog.options)) {
        const exact = resolveStructure(low);
        if (exact) {
            return {
                type: 'serverCmd',
                command: `/locate structure ${exact.id}`,
                ack: `Ищу ${exact.label} командой /locate.`,
            };
        }
        for (const opt of pendingDialog.options) {
            if (opt.aliases.some(a => low === a || (a.length >= 3 && low.includes(a)))) {
                return {
                    type: 'serverCmd',
                    command: `/locate structure ${opt.id}`,
                    ack: `Ищу ${opt.label} командой /locate.`,
                };
            }
        }
    }

    return null;
}

function normalizeSlashBody(raw) {
    return String(raw || '')
        .trim()
        .replace(/^(?:команду|команда|консоль|введи|выполни|пропиши|сервер)\s+/iu, '')
        .trim();
}

function extractCountFromPhrase(low) {
    const mStack = low.match(/(\d+)\s*стак/u);
    if (mStack) return Math.max(1, Math.min(256, Number(mStack[1]) * 64));
    const mNum = low.match(/(?:^|\s)(\d{1,3})(?:\s*(?:шт|штук|штуки|штука))?(?:\s|$)/u);
    if (mNum) return Math.max(1, Math.min(256, Number(mNum[1])));
    return null;
}

/**
 * Разбирает ответ пользователя на уточнение телепорта ("меня к Ник", "ко мне", "100 64 -20", "Ник").
 */
export function parseTpClarification(rawText, sender = 'Player', bot = null, whoDefault = sender) {
    const text = String(rawText || '').trim();
    const low = text.toLowerCase().replace(/ё/g, 'е').trim();
    const botName = bot?.username || 'HorizonBot';
    const who = whoDefault || sender;

    const coords = low.match(/^(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$/u);
    if (coords) {
        return {
            type: 'serverCmd',
            command: `/tp ${who} ${coords[1]} ${coords[2]} ${coords[3]}`,
            ack: `Телепортирую ${who} на [${coords[1]}, ${coords[2]}, ${coords[3]}].`,
        };
    }
    if (/^(?:ко\s+мне|к\s+мне)$/u.test(low)) {
        return { type: 'serverCmd', command: `/tp ${botName} ${sender}`, ack: `Телепортируюсь к ${sender}.` };
    }
    if (/^(?:к\s+тебе|к\s+боту|да)$/u.test(low)) {
        return { type: 'serverCmd', command: `/tp ${who} ${botName}`, ack: `Телепортирую ${who} к себе.` };
    }
    let m = text.match(/^(?:меня\s+)?(?:к|на)\s+([A-Za-zА-Яа-яЁё0-9_]{2,20})$/iu);
    if (m) {
        const res = resolveTpTargetOrReply(m[1], bot);
        if (!res.ok) return res.reply;
        return { type: 'serverCmd', command: `/tp ${sender} ${res.name}`, ack: `Телепортирую ${sender} к ${res.name}.` };
    }
    m = text.match(/^(?:ко\s+мне|к\s+мне)\s+([A-Za-zА-Яа-яЁё0-9_]{2,20})$/iu);
    if (m) {
        const res = resolveTpTargetOrReply(m[1], bot);
        if (!res.ok) return res.reply;
        return { type: 'serverCmd', command: `/tp ${res.name} ${sender}`, ack: `Телепортирую ${res.name} к ${sender}.` };
    }
    m = text.match(/^([A-Za-zА-Яа-яЁё0-9_]{2,20})\s+ко\s+мне$/iu);
    if (m) {
        const res = resolveTpTargetOrReply(m[1], bot);
        if (!res.ok) return res.reply;
        return { type: 'serverCmd', command: `/tp ${res.name} ${sender}`, ack: `Телепортирую ${res.name} к ${sender}.` };
    }
    m = text.match(/^([A-Za-zА-Яа-яЁё0-9_]{2,20})\s+к\s+([A-Za-zА-Яа-яЁё0-9_]{2,20})$/iu);
    if (m) {
        const r1 = resolveTpTargetOrReply(m[1], bot);
        if (!r1.ok) return r1.reply;
        const r2 = resolveTpTargetOrReply(m[2], bot);
        if (!r2.ok) return r2.reply;
        return { type: 'serverCmd', command: `/tp ${r1.name} ${r2.name}`, ack: `Телепортирую ${r1.name} к ${r2.name}.` };
    }
    m = text.match(/^([A-Za-zА-Яа-яЁё0-9_]{2,20})$/iu);
    if (m) {
        const res = resolveTpTargetOrReply(m[1], bot);
        if (!res.ok) return res.reply;
        return { type: 'serverCmd', command: `/tp ${who} ${res.name}`, ack: `Телепортирую ${who} к ${res.name}.` };
    }
    return null;
}

/**
 * Распознаёт русскоязычные серверные команды (OP) и произвольные слэш-команды Minecraft.
 */
export function parseNaturalServerCommand(rawText, sender = 'Player', bot = null) {
    const text = String(rawText || '').trim();
    if (!text) return null;
    const low = text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
    const botName = bot?.username || 'HorizonBot';

    // 1. Прямые слэш-команды ("/weather clear", "/locate structure village", "введи /time set day", "команда gamemode creative")
    if (/^\/[a-z][a-z0-9_:-]*(?:\s+.*)?$/i.test(text)) {
        return {
            type: 'serverCmd',
            command: text,
            ack: `Выполняю команду: ${text}`,
        };
    }
    const prefixCmd = text.match(/^(?:команда|консоль|введи|выполни|пропиши|сервер)\s+(.+)$/iu);
    if (prefixCmd) {
        const body = normalizeSlashBody(prefixCmd[1]).replace(/^\//, '');
        if (/^[a-z][a-z0-9_:-]*(?:\s+.*)?$/i.test(body)) {
            const cmd = `/${body}`;
            return {
                type: 'serverCmd',
                command: cmd,
                ack: `Выполняю команду: ${cmd}`,
            };
        }
    }

    // "ко мне тп" -> телепортируем бота к игроку
    if (/^ко\s+мне\s+(?:тп|тпшни|телепорт|телепортни|tp)$/iu.test(low)) {
        return {
            type: 'serverCmd',
            command: `/tp ${botName} ${sender}`,
            ack: `Телепортируюсь к ${sender}.`,
        };
    }

    // 2. Телепортация ("тп меня к Нику", "меня тп фастом в ад", "тп меня на 20 блоков вперед", "телепортни")
    if (/^(?:(?:меня|его|ее|их)\s+)?(?:тп|тпшни|телепорт|телепортни|телепортируй|tp)(?:\s|$)/iu.test(low)) {
        const leadingTarget = /^(?:меня|его|ее|их)\s+/iu.test(low);
        const cleanedTp = text
            .replace(/^(?:(?:меня|его|ее|их)\s+)?(?:тп|тпшни|телепорт|телепортни|телепортируй|tp)(?:\s+(?:фаст|фастом|быстро|срочно|пж|пожалуйста))*/iu, '')
            .replace(/\s+(?:фаст|фастом|быстро|срочно|пж|пожалуйста)$/iu, '')
            .trim();
        const cleanedLow = cleanedTp.toLowerCase().replace(/ё/g, 'е').trim();

        // Относительный телепорт игрока: "тп меня на 20 блоков вперед / назад / вверх / вниз"
        const relMatch = cleanedLow.match(/^(?:меня\s+)?на\s+(\d{1,3})\s*(?:бл\p{L}*)?\s*(вперед|назад|вверх|вниз)$/u);
        if (relMatch) {
            const dist = Math.max(1, Math.min(200, Number(relMatch[1]) || 10));
            const dir = relMatch[2];
            const pEnt = bot?.players?.[sender]?.entity;
            if (pEnt?.position) {
                const pos = pEnt.position;
                let nx = pos.x;
                let ny = pos.y;
                let nz = pos.z;
                if (dir === 'вверх') ny += dist;
                else if (dir === 'вниз') ny -= dist;
                else {
                    const yaw = Number(pEnt.yaw || 0);
                    const sign = dir === 'вперед' ? 1 : -1;
                    nx += -Math.sin(yaw) * dist * sign;
                    nz += -Math.cos(yaw) * dist * sign;
                }
                const rx = Math.round(nx * 10) / 10;
                const ry = Math.round(ny * 10) / 10;
                const rz = Math.round(nz * 10) / 10;
                return {
                    type: 'serverCmd',
                    command: `/tp ${sender} ${rx} ${ry} ${rz}`,
                    ack: `Телепортирую ${sender} на ${dist} бл. ${dir}.`,
                };
            }
        }

        // Телепорт в измерение ("тп меня в ад", "меня тп фастом в ад", "тп в энд меня")
        if (/(?:в\s+ад|в\s+незер|в\s+nether)/u.test(cleanedLow)) {
            return {
                type: 'serverCmd',
                command: `/execute in minecraft:the_nether run tp ${sender} 0 80 0`,
                ack: `Телепортирую ${sender} в Незер (Ад).`,
            };
        }
        if (/(?:в\s+энд|в\s+край|в\s+end)/u.test(cleanedLow)) {
            return {
                type: 'serverCmd',
                command: `/execute in minecraft:the_end run tp ${sender} 0 64 0`,
                ack: `Телепортирую ${sender} в Край (Энд).`,
            };
        }
        if (/(?:в\s+обычный\s+мир|в\s+оверворлд|в\s+overworld)/u.test(cleanedLow)) {
            return {
                type: 'serverCmd',
                command: `/execute in minecraft:overworld run tp ${sender} 0 80 0`,
                ack: `Телепортирую ${sender} в обычный мир.`,
            };
        }

        // Просто "тп" / "телепортни" / "тп фаст" / "тп меня" / "меня тп"
        if (!cleanedLow || /^(?:меня|его|ее|их)$/u.test(cleanedLow)) {
            return {
                type: 'opDialog',
                dialog: { kind: 'tp_clarify', who: sender },
                prompt: `Кого и куда телепортировать? Напиши, например: «меня к <Ник>», «ко мне», «к тебе» или координаты «100 64 -20».`,
            };
        }

        // "тп меня к нему" / "тп к нему"
        if (/^(?:меня\s+)?к\s+(?:нему|ней|другу|игроку)$/u.test(cleanedLow)) {
            const others = getOtherOnlinePlayers(bot, [sender]);
            if (others.length === 1) {
                return {
                    type: 'serverCmd',
                    command: `/tp ${sender} ${others[0]}`,
                    ack: `Телепортирую ${sender} к ${others[0]}.`,
                };
            }
            if (others.length > 1) {
                return {
                    type: 'opDialog',
                    dialog: { kind: 'tp_target', who: sender, candidates: others },
                    prompt: `К кому именно телепортировать? На сервере: ${others.join(', ')}. Напиши ник!`,
                };
            }
            return {
                type: 'opDialog',
                dialog: { kind: 'tp_target', who: sender, defaultBot: true },
                prompt: `Кроме нас никого нет. Телепортировать тебя ко мне (${botName})? Напиши «да» или координаты X Y Z.`,
            };
        }

        // "тп ко мне" / "тп себя ко мне" / "тп бота ко мне"
        if (/^(?:(?:себя|бота)\s+)?ко\s+мне$/u.test(cleanedLow)) {
            return {
                type: 'serverCmd',
                command: `/tp ${botName} ${sender}`,
                ack: `Телепортируюсь к ${sender}.`,
            };
        }

        // "тп меня к тебе" / "тп к тебе" / "тп к боту"
        if (/^(?:меня\s+)?к\s+(?:тебе|себе|боту)$/u.test(cleanedLow)) {
            return {
                type: 'serverCmd',
                command: `/tp ${sender} ${botName}`,
                ack: `Телепортирую ${sender} к себе.`,
            };
        }

        // "тп ко мне <Ник>" / "тп к мне <Ник>" ("тп ко мне pitypik")
        let m = cleanedTp.match(/^(?:ко\s+мне|к\s+мне)\s+([A-Za-zА-Яа-яЁё0-9_]{2,20})$/iu);
        if (m) {
            const res = resolveTpTargetOrReply(m[1], bot);
            if (!res.ok) return res.reply;
            return {
                type: 'serverCmd',
                command: `/tp ${res.name} ${sender}`,
                ack: `Телепортирую ${res.name} к ${sender}.`,
            };
        }

        // "тп меня к <Ник>" / "тп к <Ник>" / "тп меня в деревню" / "тп в бастион"
        m = cleanedTp.match(/^(?:меня\s+)?(?:к|в|на|до)\s+([A-Za-zА-Яа-яЁё0-9_\s]{2,32})$/iu);
        if (m) {
            const structRes = resolveStructureOrPrompt(m[1].trim());
            if (structRes?.kind === 'exact') {
                return {
                    type: 'locateAndTp',
                    command: `/locate structure ${structRes.id}`,
                    tpTarget: sender,
                    structureLabel: structRes.label,
                    ack: `Ищу ${structRes.label} командой /locate и телепортирую туда после нахождения координат.`,
                };
            }
            const res = resolveTpTargetOrReply(m[1].trim(), bot);
            if (!res.ok) return res.reply;
            return {
                type: 'serverCmd',
                command: `/tp ${sender} ${res.name}`,
                ack: `Телепортирую ${sender} к ${res.name}.`,
            };
        }

        // "тп <Ник> ко мне"
        m = cleanedTp.match(/^([A-Za-zА-Яа-яЁё0-9_]{2,20})\s+ко\s+мне$/iu);
        if (m) {
            const res = resolveTpTargetOrReply(m[1], bot);
            if (!res.ok) return res.reply;
            return {
                type: 'serverCmd',
                command: `/tp ${res.name} ${sender}`,
                ack: `Телепортирую ${res.name} к ${sender}.`,
            };
        }

        // "тп <Ник1> к <Ник2>"
        m = cleanedTp.match(/^([A-Za-zА-Яа-яЁё0-9_]{2,20})\s+к\s+([A-Za-zА-Яа-яЁё0-9_]{2,20})$/iu);
        if (m) {
            const r1 = resolveTpTargetOrReply(m[1], bot);
            if (!r1.ok) return r1.reply;
            const r2 = resolveTpTargetOrReply(m[2], bot);
            if (!r2.ok) return r2.reply;
            return {
                type: 'serverCmd',
                command: `/tp ${r1.name} ${r2.name}`,
                ack: `Телепортирую ${r1.name} к ${r2.name}.`,
            };
        }

        // "тп меня на X Y Z" / "тп X Y Z"
        m = cleanedLow.match(/^(?:меня\s+)?(?:на\s+)?(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)$/u);
        if (m) {
            return {
                type: 'serverCmd',
                command: `/tp ${sender} ${m[1]} ${m[2]} ${m[3]}`,
                ack: `Телепортирую ${sender} на [${m[1]}, ${m[2]}, ${m[3]}].`,
            };
        }

        // "тп <Ник>" (один ник -> считаем телепортом отправителя к нему)
        m = cleanedTp.match(/^([A-Za-zА-Яа-яЁё0-9_]{2,20})$/iu);
        if (m) {
            const res = resolveTpTargetOrReply(m[1], bot);
            if (!res.ok) return res.reply;
            return {
                type: 'serverCmd',
                command: `/tp ${sender} ${res.name}`,
                ack: `Телепортирую ${sender} к ${res.name}.`,
            };
        }
    }

    // 3. Явная консольная выдача ("выдай 16 палок", "выдай алмазный меч", "выдай мне палку")
    const giveCmd = text.match(/^(?:выдай|заспавни\s+предмет|give)(?:\s+мне)?\s+(.+)$/iu);
    if (giveCmd) {
        const rest = giveCmd[1].trim();
        const count = extractCountFromPhrase(rest.toLowerCase());
        const itemRaw = rest.replace(/\b\d{1,3}\b/g, '').replace(/(?<=^|\s)(?:шт|штук[аи]?|стак\p{L}*)(?=$|\s)/giu, '').trim();
        const resolved = resolveItemOrBlock(itemRaw, 'give');
        if (resolved === 'armor_trim_smithing_template') {
            return {
                type: 'reply',
                text: 'Уточни, какую именно отделку выдать: незеритовое улучшение, отделка тишина, рыло, ребро, око, шпиль, страж, дюна, поток, болт и др.',
            };
        }
        if (resolved) {
            const vanillaId = toVanillaGiveItemId(resolved);
            if (count != null) {
                return {
                    type: 'serverCmd',
                    command: `/give ${sender} minecraft:${vanillaId} ${count}`,
                    ack: `Выдаю ${ruLabel(resolved)} (${count} шт.) через консоль.`,
                };
            }
            return {
                type: 'opDialog',
                dialog: { kind: 'give_count', item: resolved, target: sender },
                prompt: `В каком количестве выдать ${ruLabel(resolved)} через консоль? Напиши число (например: 1, 16 или 64).`,
            };
        }
        return {
            type: 'reply',
            text: `Не распознал предмет «${itemRaw}» для выдачи. Уточни название (например: незеритовое улучшение, отделка тишина) или используй /give ${sender} minecraft:<id> 1.`,
        };
    }

    // 4. Время и погода
    if (/^(?:сделай|поставь|включи|вруби)\s+(?:день|утро|ночь|полдень|полночь|закат)$/u.test(low)) {
        const timeMap = { день: 'day', утро: '1000', ночь: 'night', полдень: 'noon', полночь: 'midnight', закат: '12500' };
        const word = low.split(' ').pop();
        const val = timeMap[word] || 'day';
        return { type: 'serverCmd', command: `/time set ${val}`, ack: `Ставлю время: ${word}.` };
    }
    const clearWeatherM = low.match(/^(?:убери|выключи|выруби|отключи|останови)\s+([а-яё]{4,10})$/u);
    if (/^(?:убери\s+дождь|выключи\s+дождь|выруби\s+дождь|ясная\s+погода|солнечно|включи\s+солнце|вруби\s+солнце|weather\s+clear)$/u.test(low) ||
        (clearWeatherM && (levenshtein(clearWeatherM[1], 'дождь') <= 2 || levenshtein(clearWeatherM[1], 'грозу') <= 2 || levenshtein(clearWeatherM[1], 'гроза') <= 2))) {
        return { type: 'serverCmd', command: '/weather clear', ack: 'Убираю дождь (ясная погода).' };
    }
    if (/^(?:включи\s+дождь|вруби\s+дождь|сделай\s+дождь|поставь\s+дождь|weather\s+rain)$/u.test(low)) {
        return { type: 'serverCmd', command: '/weather rain', ack: 'Включаю дождь.' };
    }
    if (/^(?:включи\s+грозу|вруби\s+грозу|сделай\s+грозу|поставь\s+грозу|weather\s+thunder)$/u.test(low)) {
        return { type: 'serverCmd', command: '/weather thunder', ack: 'Включаю грозу.' };
    }

    // 5. Режим игры (gamemode)
    const gmMatch = low.match(/^(?:включи|поставь|сделай|дай)?\s*(?:режим\s+)?(?:креатив|творческий|выживание|сурвайвал|наблюдатель|спектатор|приключение|гм\s*[0123]|gamemode\s+\w+)$/u);
    if (gmMatch) {
        let mode = 'survival';
        if (/креатив|творческ|гм\s*1|creative/u.test(low)) mode = 'creative';
        else if (/наблюдател|спектатор|гм\s*3|spectator/u.test(low)) mode = 'spectator';
        else if (/приключен|гм\s*2|adventure/u.test(low)) mode = 'adventure';
        return { type: 'serverCmd', command: `/gamemode ${mode} ${sender}`, ack: `Переключаю режим игры (${mode}) для ${sender}.` };
    }

    // 6. Правило сохранения инвентаря
    const keepMatch = low.match(/^(?:сохранение\s+инвентаря|keepinventory)\s+(вкл|on|true|1|выкл|off|false|0)$/u);
    if (keepMatch) {
        const on = ['вкл', 'on', 'true', '1'].includes(keepMatch[1]);
        return {
            type: 'serverCmd',
            command: `/gamerule keepInventory ${on}`,
            ack: `Правило keepInventory: ${on ? 'включено' : 'выключено'}.`,
        };
    }

    // 7. Лечение и эффекты
    if (/^(?:вылечи|исцели|подлечи)(?:\s+(?:меня|мне))?$|^(?:хил)\s+меня$/u.test(low)) {
        return { type: 'serverCmd', command: `/effect give ${sender} minecraft:instant_health 1 2`, ack: `Лечу ${sender}.` };
    }
    if (/^(?:убери|сними|очисти)(?:\s+(?:мне|с\s+меня|все|вс[её]))*\s+[эе]фф?екты?(?:\s+(?:мне|с\s+меня|все|вс[её]))*$/u.test(low)) {
        return { type: 'serverCmd', command: `/effect clear ${sender}`, ack: `Снимаю все эффекты с ${sender}.` };
    }
    if (/^(?:дай|включи)(?:\s+мне)?\s+(?:ночное\s+зрение|скорость|силу|регенерацию|невидимость)$/u.test(low)) {
        let eff = 'speed';
        if (/ночное\s+зрение/u.test(low)) eff = 'night_vision';
        else if (/силу/u.test(low)) eff = 'strength';
        else if (/регенерац/u.test(low)) eff = 'regeneration';
        else if (/невидим/u.test(low)) eff = 'invisibility';
        return { type: 'serverCmd', command: `/effect give ${sender} minecraft:${eff} 300 1`, ack: `Выдаю эффект ${eff} для ${sender}.` };
    }

    // 8. Призыв мобов / очистка мобов / поиск структур
    const summonMatch = text.match(/^(?:заспавни|призови|summon)\s+(.+)$/iu);
    if (summonMatch) {
        const mob = resolveMob(summonMatch[1]);
        if (mob && mob !== 'hostile') {
            return { type: 'serverCmd', command: `/summon minecraft:${mob}`, ack: `Спавню ${ruLabel(mob)}.` };
        }
    }
    if (/^(?:убери\s+всех\s+мобов|очисти\s+мобов|удали\s+мобов)$/u.test(low)) {
        return { type: 'serverCmd', command: '/kill @e[type=!player,type=!item]', ack: 'Убираю мобов командой /kill.' };
    }
    if (/^(?:найди|ищи|поищи|локация)\s+(.+)$/u.test(low)) {
        const rest = low.replace(/^(?:найди|ищи|поищи|локация)\s+/u, '');
        const res = resolveStructureOrPrompt(rest);
        if (res) {
            if (res.kind === 'exact') {
                return { type: 'serverCmd', command: `/locate structure ${res.id}`, ack: `Ищу ${res.label} командой /locate.` };
            }
            if (res.kind === 'ask_which') {
                return { type: 'opDialog', dialog: { kind: 'structure_choice' }, prompt: res.prompt };
            }
            if (res.kind === 'disambiguate') {
                return { type: 'opDialog', dialog: { kind: 'structure_disambiguate', options: res.options }, prompt: res.prompt };
            }
        }
    }

    return null;
}
