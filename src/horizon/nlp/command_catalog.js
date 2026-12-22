// Каталог команд, стеммы глаголов и базовый NLP-парсинг для Horizon (вынесены из command_router.js)

import { levenshtein } from '../mc_ru_dict.js';
import { stemRu, damerauLevenshtein } from './ru_morphology.js';

export const HELP_TEXT =
    'Команды: за мной | иди ко мне | охраняй | защищайся | добудь 10 дерева и скинь мне | дай палку | тп меня к игроку | /команда | копай безопасно | спустись до -54 | разгрузись | забери всё из сундука | улучши броню | сними броню | скрафти инструменты | построй мост | освети | собери урожай | покорми животных | принеси еду | закрой лаву | порыбачь | фарми опыт | переплавь всю руду | вернись за вещами | возьми меч | тотем в левую руку | убей крипера | ищи алмазы | вылечись | дебаг | что делаешь | стоп';

export const COMMAND_SUGGESTIONS = [
    { example: 'следуй за мной', keywords: ['следуй', 'мной', 'за', 'беги', 'ходи', 'иди'] },
    { example: 'подойди ко мне', keywords: ['подойди', 'ко', 'мне', 'сюда', 'рядом', 'приди'] },
    { example: 'охраняй меня', keywords: ['охраняй', 'охрана', 'прикрой', 'телохранитель'] },
    { example: 'защищайся', keywords: ['защищайся', 'отбивайся', 'дерись', 'самооборона'] },
    { example: 'охраняй всех', keywords: ['охраняй', 'всех', 'нас', 'команду'] },
    { example: 'добудь 10 дерева и скинь мне', keywords: ['добудь', 'наруби', 'дерево', 'бревна', 'принеси', 'скинь'] },
    { example: 'добудь 16 дерева и положи в сундук', keywords: ['добудь', 'положи', 'сундук', 'сложи'] },
    { example: 'разгрузись', keywords: ['разгрузись', 'сложи', 'выгрузи', 'сундук', 'лишнее'] },
    { example: 'забери всё из сундука', keywords: ['забери', 'сундука', 'очисти', 'достань'] },
    { example: 'улучши броню', keywords: ['улучши', 'броню', 'сет', 'инструменты', 'сними'] },
    { example: 'построй мост 12', keywords: ['мост', 'построй', 'переправа'] },
    { example: 'освети', keywords: ['освети', 'факелы', 'свет', 'темно'] },
    { example: 'собери урожай', keywords: ['урожай', 'ферма', 'пшеницу', 'пересади'] },
    { example: 'покорми животных', keywords: ['покорми', 'размножь', 'животных', 'коров', 'овец'] },
    { example: 'принеси еду', keywords: ['еду', 'еды', 'накорми', 'мясо'] },
    { example: 'закрой лаву', keywords: ['закрой', 'застрой', 'лаву', 'воду', 'заделай'] },
    { example: 'спустись до -54', keywords: ['спустись', 'высоты', 'лестница', 'высоту'] },
    { example: 'порыбачь', keywords: ['порыбачь', 'рыбалка', 'налови', 'рыбы', 'удочкой'] },
    { example: 'фарми опыт', keywords: ['фарми', 'опыт', 'мобов', 'пофарми'] },
    { example: 'переплавь всю руду', keywords: ['переплавь', 'руду', 'всю', 'печь'] },
    { example: 'спустись за алмазами', keywords: ['спустись', 'шахту', 'алмазами', 'железом', 'глубже'] },
    { example: 'вернись за вещами', keywords: ['вернись', 'вещами', 'лут', 'забери', 'смерти'] },
    { example: 'тп меня к игроку', keywords: ['телепорт', 'телепортни', 'перемести'] },
    { example: 'копай безопасно', keywords: ['безопасно', 'обход', 'прокопай', 'доберись'] },
    { example: 'что делаешь', keywords: ['делаешь', 'задачи', 'пауза', 'продолжай', 'отмени'] },
    { example: 'дебаг', keywords: ['дебаг', 'диагностика', 'система', 'статус'] },
    { example: 'добудь 8 железа и скинь мне', keywords: ['железо', 'руду', 'накопай', 'принеси', 'копай'] },
    { example: 'возьми меч в руки', keywords: ['возьми', 'меч', 'руки', 'руку', 'оружие', 'вооружись', 'кирку', 'топор'] },
    { example: 'тотем возьми в левую руку', keywords: ['тотем', 'левую', 'вторую', 'руку', 'щит'] },
    { example: 'надень броню', keywords: ['надень', 'одень', 'броню', 'доспехи', 'шлем', 'нагрудник'] },
    { example: 'скинь дерево мне', keywords: ['скинь', 'дай', 'отдай', 'выкинь', 'передай', 'поделись'] },
    { example: 'отдай всё', keywords: ['отдай', 'скинь', 'все', 'вещи', 'лут'] },
    { example: 'убей крипера', keywords: ['убей', 'атакуй', 'бей', 'дерись', 'крипера', 'зомби', 'моба', 'врага'] },
    { example: 'ищи алмазы', keywords: ['ищи', 'найди', 'поищи', 'алмазы', 'руду', 'уголь'] },
    { example: 'сделай дырку 5 на 5', keywords: ['сделай', 'выкопай', 'дырку', 'яму', 'котлован'] },
    { example: 'сделай хату в стене', keywords: ['стене', 'хату', 'землянку', 'комнату', 'пещеру', 'вырой'] },
    { example: 'построй дом', keywords: ['построй', 'дом', 'коробку', 'укрытие', 'базу', 'хату'] },
    { example: 'скрафти верстак', keywords: ['скрафти', 'создай', 'сделай', 'верстак', 'кирку', 'печь', 'палки'] },
    { example: 'переплавь железо', keywords: ['переплавь', 'пожарь', 'печь', 'слитки'] },
    { example: 'копай вниз 10', keywords: ['копай', 'вниз', 'шахту', 'глубже'] },
    { example: 'подбери лут', keywords: ['подбери', 'собери', 'земли', 'дроп', 'лут'] },
    { example: 'поешь', keywords: ['поешь', 'ешь', 'покушай', 'еда', 'голод', 'вылечись', 'похилься'] },
    { example: 'инвентарь', keywords: ['инвентарь', 'вещи', 'рюкзак', 'хп', 'статус'] },
    { example: 'осмотрись', keywords: ['осмотрись', 'вокруг', 'разведка', 'рядом'] },
    { example: 'запомни дом', keywords: ['запомни', 'дом', 'базу', 'точку', 'список', 'мест'] },
    { example: 'иди домой', keywords: ['домой', 'базу', 'вернись'] },
    { example: 'стоп', keywords: ['стоп', 'отмена', 'прекрати', 'хватит', 'стой'] },
];

export const MINE_STEMS = ['добуд', 'набуд', 'наруб', 'сруб', 'руби', 'накоп', 'выкоп', 'копай', 'копат', 'слома', 'ломай', 'добыв', 'баритон', 'baritone', 'хрей', 'xray'];
export const DELIVER_STEMS = ['скин', 'скидыв', 'выкин', 'выброс', 'кинь', 'отдай', 'отдав', 'переда', 'принес', 'достав', 'подел', 'дропн', 'дай'];
export const EQUIP_STEMS = ['возьм', 'вазьм', 'вощьм', 'возм', 'наден', 'оден', 'экипир', 'вооруж', 'держ', 'достан', 'переключ', 'снаряд'];
export const ATTACK_STEMS = ['убей', 'убит', 'атаку', 'бей', 'удар', 'завал', 'загас', 'охот', 'зачист', 'уничтож', 'приконч', 'перебе'];
export const CRAFT_STEMS = ['скрафт', 'крафт', 'созда', 'смастер'];
export const SMELT_STEMS = ['переплав', 'расплав', 'пожар', 'поджар', 'сплав'];
export const SEARCH_STEMS = ['найди', 'найлди', 'найд', 'поищ', 'ищи', 'искат'];
export const PLACE_STEMS = ['постав', 'размест', 'установ'];

export const WORD_NUMBERS = {
    один: 1, одна: 1, одну: 1, одного: 1,
    два: 2, две: 2, пару: 2, пара: 2,
    три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10,
    двенадцать: 12, пятнадцать: 15, шестнадцать: 16, двадцать: 20, тридцать: 30,
    полстака: 32, стак: 64, стака: 64,
    немного: 8, чуть: 5, много: 32,
};

export function normalizeRu(str) {
    return String(str || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[^\p{L}\p{N}_:\s-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

// Существительные-инструменты/предметы, которые НЕЛЬЗЯ нечётко матчить как глаголы (напр. "лопату" != "копат"!)
const NON_VERB_NOUN_PREFIXES = ['лопат', 'кирк', 'топор', 'мотыг', 'факел', 'сундук', 'кроват', 'дерев', 'камен', 'алмаз', 'желез', 'золот', 'брон', 'шлем', 'ботинк', 'понож', 'нагруд', 'эндерм', 'крипер', 'зомб', 'скелет', 'дракон', 'жител'];

export function wordMatchesStems(word, stems, maxTypos = 1) {
    if (!word) return false;
    const wStem = word.length >= 4 ? stemRu(word) : word;
    const isProtectedNoun = NON_VERB_NOUN_PREFIXES.some(p => word.startsWith(p));
    for (const stem of stems) {
        if (word === stem || word.startsWith(stem)) return true;
        if (wStem.length >= 3 && (wStem === stem || wStem.startsWith(stem) || (stem.length >= 4 && stemRu(stem) === wStem))) {
            return true;
        }
        if (!isProtectedNoun && word.length >= 5 && stem.length >= 5) {
            const cmp = word.slice(0, Math.min(word.length, stem.length));
            if (damerauLevenshtein(cmp, stem) <= maxTypos) return true;
        }
    }
    return false;
}

export function hasAnyVerb(words, stems, maxTypos = 1) {
    return words.some(w => wordMatchesStems(w, stems, maxTypos));
}

export function stripVerbTokens(words, ...stemGroups) {
    const allStems = stemGroups.flat();
    return words.filter(w => !wordMatchesStems(w, allStems, 1));
}

export function extractExplicitCount(raw) {
    const norm = normalizeRu(raw);
    if (!norm) return null;

    const stacksMatch = norm.match(/(\d+)\s*стак/u);
    if (stacksMatch) {
        return Math.max(1, Math.min(640, Number(stacksMatch[1]) * 64));
    }

    const numMatch = norm.match(/(?:^|\s)(\d{1,3})(?:\s*(?:шт|штук|штуки|штука|бл|блок|блока|блоков))?(?:\s|$)/u);
    if (numMatch) {
        return Math.max(1, Math.min(640, Number(numMatch[1])));
    }

    for (const w of norm.split(' ')) {
        if (WORD_NUMBERS[w] != null) return WORD_NUMBERS[w];
    }
    return null;
}

export function extractExplicitRadius(low) {
    const mRad = low.match(/(?:в\s+радиусе|радиус|до|на)\s+(\d{1,3})(?:\s*(?:бл|блок\p{L}*|м|метр\p{L}*))?/u);
    if (mRad) return { radius: Number(mRad[1]), nearWord: false };
    const mNumUnit = low.match(/(\d{1,3})\s*(?:бл|блок\p{L}*|м|метр\p{L}*)/u);
    if (mNumUnit) return { radius: Number(mNumUnit[1]), nearWord: false };
    const mTail = low.match(/(?:^|\s)(\d{1,3})$/u);
    if (mTail) return { radius: Number(mTail[1]), nearWord: false };
    if (/(?:^|\s)(?:рядом|поблизости|тут|вокруг)(?=\s|$)/u.test(low)) {
        return { radius: 32, nearWord: true };
    }
    return null;
}

export function suggestClosestCommands(rawText, customReason = null) {
    const norm = normalizeRu(rawText);
    const tokens = norm.split(' ').filter(w => w.length >= 2);

    const scored = COMMAND_SUGGESTIONS.map(entry => {
        let score = 0;
        for (const tok of tokens) {
            for (const kw of entry.keywords) {
                if (tok === kw || (tok.length >= 4 && kw.length >= 4 && (tok.startsWith(kw.slice(0, 4)) || kw.startsWith(tok.slice(0, 4))))) {
                    score += 4;
                } else if (tok.length >= 4 && kw.length >= 4 && levenshtein(tok.slice(0, 5), kw.slice(0, 5)) <= 1) {
                    score += 2.5;
                }
            }
        }
        return { example: entry.example, score };
    }).sort((a, b) => b.score - a.score);

    const top = scored.filter(s => s.score > 0).slice(0, 2).map(s => `«${s.example}»`);
    const fallback = top.length > 0
        ? top.join(' или ')
        : '«добудь 10 дерева и скинь мне», «возьми меч в руки» или «следуй за мной»';

    if (customReason) {
        return `Извините, ${customReason}. Возможно, вы имели в виду: ${fallback}? (Напишите «помощь» для списка команд).`;
    }
    return `Извините, такой команды нет. Возможно, вы имели в виду: ${fallback}? (Напишите «помощь» для списка команд).`;
}

export function stripBotAddress(message, botName) {
    const trimmed = String(message || '').trim();
    if (!trimmed) return { text: '', addressed: false };

    const candidates = [botName, 'бот', 'bot', 'скрипт', 'script', 'напарник', 'помощник', 'andy']
        .filter(Boolean)
        .map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));

    const re = new RegExp(`^@?(?:${candidates.join('|')})(?:\\s*[,:!\\-]\\s*|\\s+)(.+)$`, 'iu');
    const m = trimmed.match(re);
    if (m) {
        return { text: m[1].trim(), addressed: true };
    }
    return { text: trimmed, addressed: false };
}

export function containsActionVerb(segment) {
    const norm = normalizeRu(segment);
    if (/(?:в\s+лев\p{L}*|во\s+втор\p{L}*|в\s+прав\p{L}*|в\s+рук[иуе])/u.test(norm)) return true;
    if (/(?:^|\s)(?:ко\s+мне|за\s+мной)(?=$|\s)/u.test(norm)) return true;
    const segWords = norm.split(' ').filter(Boolean);
    if (segWords.length === 0) return false;
    const exactActionWords = new Set([
        'иди', 'подойди', 'следуй', 'стой', 'жди', 'охраняй', 'защищай',
        'осмотрись', 'инвентарь', 'поешь', 'спи', 'построй', 'сделай', 'отойди', 'подбери',
    ]);
    if (segWords.some(w => exactActionWords.has(w))) return true;
    return hasAnyVerb(segWords, [
        ...MINE_STEMS, ...DELIVER_STEMS, ...EQUIP_STEMS, ...ATTACK_STEMS,
        ...CRAFT_STEMS, ...SMELT_STEMS, ...SEARCH_STEMS, ...PLACE_STEMS,
    ], 1);
}
