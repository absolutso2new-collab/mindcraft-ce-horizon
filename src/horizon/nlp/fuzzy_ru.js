// 5-ступенчатый NLP-нормализатор входящих русских сообщений чата для Horizon Bot.
// Работает ТОЛЬКО на входящих сообщениях чата (0% нагрузки на physicsTick).
import { fuzzyCorrectRuWord, rewriteRussianIdioms } from './ru_morphology.js';

const SPLIT_GLUED_MAP = new Map([
    ['комне', 'ко мне'],
    ['замной', 'за мной'],
    ['влодку', 'в лодку'],
    ['влодке', 'в лодке'],
    ['излодки', 'из лодки'],
    ['ввагонетку', 'в вагонетку'],
    ['всундук', 'в сундук'],
    ['изсундука', 'из сундука'],
    ['влевую', 'в левую'],
    ['вправую', 'в правую'],
    ['вруку', 'в руку'],
    ['отдайвсе', 'отдай все'],
    ['отдайвсё', 'отдай всё'],
    ['небей', 'не бей'],
    ['домойиди', 'домой иди'],
    ['идидомой', 'иди домой'],
    ['набазу', 'на базу'],
    ['нанаковальне', 'на наковальне'],
    ['снаковальни', 'с наковальни'],
    ['донезерита', 'до незерита'],
    ['доалмазов', 'до алмазов'],
    ['дожелеза', 'до железа'],
    ['безразницы', 'без разницы'],
    ['всеравно', 'все равно'],
    ['всёравно', 'всё равно'],
    ['пофигу', 'пофиг'],
    ['какойугодно', 'любой'],
]);

const TYPO_WORD_MAP = new Map([
    ['сядб', 'сядь'],
    ['сядька', 'сядь'],
    ['лотку', 'лодку'],
    ['лотка', 'лодка'],
    ['выдац', 'выдай'],
    ['лорждт', 'дождь'],
    ['лотке', 'лодке'],
    ['поченил', 'почини'],
    ['поченить', 'почини'],
    ['почени', 'почини'],
    ['пачини', 'почини'],
    ['расартируй', 'рассортируй'],
    ['рассортруй', 'рассортируй'],
    ['расартировать', 'рассортируй'],
    ['расортируй', 'рассортируй'],
    ['создац', 'создай'],
    ['создкай', 'создай'],
    ['создкаи', 'создай'],
    ['сделац', 'сделай'],
    ['выкинт', 'выкинь'],
    ['выкини', 'выкинь'],
    ['выравняй', 'выровняй'],
    ['выравнять', 'выровняй'],
    ['выравнить', 'выровняй'],
    ['осталлось', 'осталось'],
    ['осталося', 'осталось'],
    ['эфекты', 'эффекты'],
    ['эфект', 'эффект'],
    ['эфектов', 'эффектов'],
    ['миеня', 'меня'],
    ['подберит', 'подбери'],
    ['наковалне', 'наковальне'],
    ['наковалню', 'наковальню'],
    ['незерета', 'незерита'],
    ['незерита', 'незерита'],
    ['чаравальня', 'чаровальня'],
    ['чаравальню', 'чаровальню'],
    ['зачаруи', 'зачаруй'],
    ['домиук', 'домик'],
    ['домиг', 'домик'],
    ['вокруге', 'вокруг'],
    ['командый', 'командный'],
    ['командний', 'командный'],
    ['езе', 'еще'],
    ['пигленами', 'пиглинами'],
    ['пигленов', 'пиглинов'],
    ['жытелями', 'жителями'],
    ['жытеля', 'жителя'],
    ['пшеници', 'пшеницы'],
    ['портол', 'портал'],
    ['ваганетку', 'вагонетку'],
    ['ваганетка', 'вагонетка'],
    ['печьки', 'печки'],
    ['сундуке', 'сундуке'],
    ['деревнь', 'деревню'],
    ['деревни', 'деревню'],
    ['чтьобы', 'чтобы'],
    ['штобы', 'чтобы'],
    ['ктьо', 'кто'],
    ['полс', 'после'],
    ['ераствания', 'расставания'],
]);

// Корни, в которых двойная буква является правильной (не схлопывать)
const VALID_DOUBLE_RE = /(?:рассорт|эффект|кристалл|каменн|деревянн|железн|кожан|стеклянн|глинян|аккурат|пассаж|групп|класс|масс|поддерж|рассказ|программ|территор|ссылк|отталк|оттащ|подд|вверх|ввест|бессм|рассвет|восстан|суббот|коллекц|металл)/u;

// Известные валидные английские команды и служебные слова, которые НЕЛЬЗЯ переводить из Qwerty -> Йцукен
const KNOWN_ENGLISH_WORDS = new Set([
    'stop', 'help', 'cancel', 'abort', 'hi', 'hello', 'commands', 'tasks', 'debug',
    'jump', 'crouch', 'follow', 'guard', 'stay', 'come', 'ok', 'yes', 'no', 'allow',
    'go', 'home', 'base', 'sleep', 'mine', 'craft', 'give', 'drop', 'take', 'kill',
    'attack', 'eat', 'heal', 'status', 'report', 'stealth', 'boat', 'anvil', 'trade',
    'barter', 'sort', 'smelt', 'portal', 'farm', 'flatten', 'iron', 'diamond', 'stone',
    'wood', 'netherite', 'bow', 'sword', 'axe', 'pickaxe', 'shield', 'armor',
]);

const QWERTY_TO_RU = {
    q: 'й', w: 'ц', e: 'у', r: 'к', t: 'е', y: 'н', u: 'г', i: 'ш', o: 'щ', p: 'з',
    '[': 'х', ']': 'ъ',
    a: 'ф', s: 'ы', d: 'в', f: 'а', g: 'п', h: 'р', j: 'о', k: 'л', l: 'д',
    ';': 'ж', "'": 'э',
    z: 'я', x: 'ч', c: 'с', v: 'м', b: 'и', n: 'т', m: 'ь',
    ',': 'б', '.': 'ю', '`': 'ё',
    Q: 'Й', W: 'Ц', E: 'У', R: 'К', T: 'Е', Y: 'Н', U: 'Г', I: 'Ш', O: 'Щ', P: 'З',
    '{': 'Х', '}': 'Ъ',
    A: 'Ф', S: 'Ы', D: 'В', F: 'А', G: 'П', H: 'Р', J: 'О', K: 'Л', L: 'Д',
    ':': 'Ж', '"': 'Э',
    Z: 'Я', X: 'Ч', C: 'С', V: 'М', B: 'И', N: 'Т', M: 'Ь',
    '<': 'Б', '>': 'Ю', '~': 'Ё',
};

export function convertQwertyToRu(input) {
    let out = '';
    for (let i = 0; i < input.length; i++) {
        const ch = input[i];
        out += QWERTY_TO_RU[ch] ?? ch;
    }
    return out;
}

function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Шаг 1: маскировка ников онлайн-игроков, чисел и координат.
 */
function maskProtectedTokens(raw, bot) {
    const tokens = [];
    let masked = raw;
    const put = (val) => {
        const idx = tokens.length;
        tokens.push(val);
        return `\u0000M${idx}\u0000`;
    };

    // 1. Ники онлайн-игроков (от длинных к коротким)
    const playerNames = Object.keys(bot?.players || {})
        .filter(n => n && n.length >= 2)
        .sort((a, b) => b.length - a.length);
    for (const name of playerNames) {
        const re = new RegExp(`(?<=^|[\\s,.:;!?()"'])${escapeRegExp(name)}(?=$|[\\s,.:;!?()"'])`, 'giu');
        masked = masked.replace(re, (m) => put(m));
    }

    // 2. Координаты / числа (включая отрицательные и x=10, ~10)
    masked = masked.replace(/(?<=^|[\s,.:;!?()"'])(?:[xyz]\s*=\s*-?\d+(?:\.\d+)?|~-?\d*(?:\.\d+)?|-?\d+(?:\.\d+)?)(?=$|[\s,.:;!?()"'])/giu, (m) => put(m));

    return { masked, tokens };
}

function unmaskProtectedTokens(str, tokens) {
    if (!tokens.length) return str;
    return str.replace(/\u0000M(\d+)\u0000/g, (_, idx) => tokens[Number(idx)] ?? '');
}

function collapseTyposInWord(word) {
    if (!word || word.includes('\u0000')) return word;
    const low = word.toLowerCase();

    // Шаг 2: расклейка слипшихся слов (O(1))
    const unglued = SPLIT_GLUED_MAP.get(low);
    if (unglued) return unglued;

    // Шаг 3a: прямой словарь частых опечаток (O(1))
    const directTypo = TYPO_WORD_MAP.get(low);
    if (directTypo) return directTypo;

    // Защита коротких слов (< 5 букв): никакого фонетического слияния/схлопывания,
    // чтобы никогда не путать лук/люк, меч/печь, дом/дым!
    const letterLen = (low.match(/[а-яё]/gu) || []).length;
    if (letterLen < 5) return word;

    // Схлопывание 3+ одинаковых букв подряд (например "ооочень" -> "очень")
    let fixed = low.replace(/([а-яё])\1{2,}/gu, '$1');

    // Схлопывание ошибочных двойных букв в длинных словах (>= 5 букв), если не в белом списке
    if (fixed.length >= 5 && !VALID_DOUBLE_RE.test(fixed)) {
        const collapsed = fixed.replace(/([а-яё])\1/gu, '$1');
        if (TYPO_WORD_MAP.has(collapsed)) {
            return TYPO_WORD_MAP.get(collapsed);
        }
        // Схлопываем двойные гласные и нестандартные двойные согласные (кроме нн/сс)
        fixed = fixed.replace(/([аеёиоуыэюябвгджзклмпртфхцчшщ])\1/gu, '$1');
    }

    if (TYPO_WORD_MAP.has(fixed)) {
        return TYPO_WORD_MAP.get(fixed);
    }

    // Шаг 3b: Damerau-Levenshtein + ЙЦУКЕН-автокоррекция опечаток по словарю команд/предметов/мобов
    const fuzzyFixed = fuzzyCorrectRuWord(fixed);
    if (fuzzyFixed !== fixed) {
        return fuzzyFixed;
    }

    return fixed === low ? word : fixed;
}

function isLikelyEnglishOrId(raw, bot) {
    const trimmed = raw.trim();
    if (!trimmed) return true;
    // Minecraft IDs с подчёркиванием (totem_of_undying, iron_sword и т.д.)
    if (/[a-z0-9]_[a-z0-9]/i.test(trimmed)) return true;

    const playerSet = new Set(Object.keys(bot?.players || {}).map(n => n.toLowerCase()));
    const words = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return true;

    // Если все слова — валидные английские команды, ники или числа -> не трогаем раскладку
    let knownCount = 0;
    for (const w of words) {
        const clean = w.replace(/^[^a-z0-9_]+|[^a-z0-9_]+$/gi, '');
        if (!clean || /^\d+$/.test(clean) || KNOWN_ENGLISH_WORDS.has(clean) || playerSet.has(clean)) {
            knownCount++;
        }
    }
    return knownCount === words.length;
}

/**
 * 4-ступенчатый нормализатор входящего текста чата.
 * @param {string} raw
 * @param {object|null} bot
 * @param {object} [opts]
 * @param {(converted: string) => boolean} [opts.validateConverted] — проверка валидности команды для шага 4 (Qwerty -> Йцукен)
 * @returns {{ text: string, changed: boolean, layoutConverted: boolean }}
 */
export function normalizeHorizonInput(raw, bot = null, opts = {}) {
    const src = String(raw ?? '');
    const trimmed = src.trim();
    if (!trimmed) return { text: src, changed: false, layoutConverted: false };

    // Шаг 1a: слэш-команды и !-команды не трогаем вообще
    if (trimmed.startsWith('/') || trimmed.startsWith('!')) {
        return { text: src, changed: false, layoutConverted: false };
    }

    // Шаг 4 (проверка раскладки Qwerty -> Йцукен, если вообще нет кириллицы)
    const hasCyrillic = /[а-яё]/iu.test(trimmed);
    if (!hasCyrillic) {
        if (!isLikelyEnglishOrId(trimmed, bot) && typeof opts.validateConverted === 'function') {
            const { masked, tokens } = maskProtectedTokens(trimmed, bot);
            // Конвертируем только незамаскированные сегменты
            const convertedMasked = masked
                .split(/(\u0000M\d+\u0000)/g)
                .map(seg => (seg.startsWith('\u0000M') ? seg : convertQwertyToRu(seg)))
                .join('');
            const converted = unmaskProtectedTokens(convertedMasked, tokens);
            if (/[а-яё]/iu.test(converted)) {
                // Прогоним шаги 2-3 поверх сконвертированной фразы
                const post = normalizeHorizonInput(converted, bot, { ...opts, validateConverted: null });
                if (opts.validateConverted(post.text)) {
                    return { text: post.text, changed: true, layoutConverted: true };
                }
            }
        }
        return { text: src, changed: false, layoutConverted: false };
    }

    // Шаг 1b: маскировка ников и чисел
    const { masked, tokens } = maskProtectedTokens(trimmed, bot);

    // Шаги 2 и 3: пословная расклейка и нормализация опечаток (сохраняем переносы строк!)
    const normalizedMasked = masked.replace(/[\p{L}\u0000\d]+/gu, (tok) => collapseTyposInWord(tok));
    const unmasked = unmaskProtectedTokens(normalizedMasked, tokens).replace(/[ \t]+/g, ' ').trim();
    // Шаг 3.5: фразеологизмы, сленг и разговорные перефразировки ("на боковую" -> "спим", "залатай дыры" -> "заделай ямы" и т.д.)
    const result = rewriteRussianIdioms(unmasked);

    return {
        text: result,
        changed: result !== trimmed,
        layoutConverted: false,
    };
}
