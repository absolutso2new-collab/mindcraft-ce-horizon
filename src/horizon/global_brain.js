// Глобальный мозг бота (GlobalBrain) — переносится между всеми мирами:
// - выученные алиасы сленга (Learning by Correction) и явные составные макросы
// - байесовские привычки игроков (любимые количества добычи, предпочтение дай-консоль/добыча)
// - боевой тактический бандит (потери ХП по архетипам врагов) и веса инициативы Utility AI
// - откат обучения (learningHistory) и атомарная запись на диск с авто-бэкапом (.bak)

import fs from 'node:fs';
import path from 'node:path';
import { safeFileSegment } from './skill_result.js';
import { resolveItemOrBlock, resolveMob } from './mc_ru_dict.js';

const CORRECTION_STOPWORDS = new Set([
    'мне', 'тебя', 'тебе', 'меня', 'это', 'все', 'всё', 'тут', 'здесь',
    'туда', 'сюда', 'щас', 'сейчас', 'пожалуйста', 'давай', 'можешь', 'хочу', 'бот', 'наш', 'мой', 'твой',
]);

/**
 * Семантический фильтр для неявного Learning by Correction:
 * разрешает связывать две фразы ТОЛЬКО если у них общий предмет/моб/число или хотя бы 1 общий значимый корень >= 4 букв.
 */
export function isPlausibleCorrection(rawFailed, rawValid) {
    if (/[?]$|^(?:где|почему|зачем|отчего|как|сколько|скок|кто|что|че|чё|есть\s+ли|у\s+тебя|а\s+ты)(?=\s|$|[?!.,])/iu.test(String(rawFailed || '').trim())) {
        return false;
    }
    const a = normalizePhraseTemplate(rawFailed);
    const b = normalizePhraseTemplate(rawValid);
    if (!a.normPattern || !b.normPattern) return false;
    // Не связываем однословную команду-глагол (например «выдай») с уточнением («выдай 64 земли»)
    const aParts = a.normPattern.split(' ');
    const bParts = b.normPattern.split(' ');
    if (aParts.length === 1 && bParts.length >= 2 && aParts[0] === bParts[0]) {
        return false;
    }
    if (a.nums.length > 0 && b.nums.length > 0 && a.nums.some(n => b.nums.includes(n))) {
        return true;
    }
    const itemA = resolveItemOrBlock(a.normPattern, 'give') || resolveItemOrBlock(a.normPattern, 'mine') ||
        (/\b(?:хавк|жратв|пожр|похав)\p{L}*/u.test(a.normPattern) ? 'food' : null);
    const itemB = resolveItemOrBlock(b.normPattern, 'give') || resolveItemOrBlock(b.normPattern, 'mine') ||
        (/\b(?:ед[уаеы]|поест|покуш|хавк)\p{L}*/u.test(b.normPattern) ? 'food' : null);
    if (itemA && itemB && itemA === itemB) return true;

    const mobA = resolveMob(a.normPattern);
    const mobB = resolveMob(b.normPattern);
    if (mobA && mobB && mobA === mobB && mobA !== 'hostile') return true;

    const rootsOf = (pat) => pat.split(' ')
        .filter(w => w.length >= 4 && w !== '{N}' && !CORRECTION_STOPWORDS.has(w))
        .map(w => w.slice(0, 4));
    const rA = new Set(rootsOf(a.normPattern));
    const rB = rootsOf(b.normPattern);
    return rB.some(r => rA.has(r));
}

export const GLOBAL_BRAIN_VERSION = 1;
const DEFAULT_SAVE_DEBOUNCE_MS = 10_000;

export function normalizePhraseTemplate(raw) {
    const cleaned = String(raw || '')
        .toLowerCase()
        .replace(/ё/g, 'е')
        .replace(/[«»"'`!?.,;:()]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return { normPattern: '', nums: [] };
    const nums = [];
    const normPattern = cleaned.replace(/\b\d+\b/g, (numStr) => {
        nums.push(Number(numStr));
        return '{N}';
    });
    return { normPattern, nums };
}

function createEmptyBrainData() {
    return {
        version: GLOBAL_BRAIN_VERSION,
        ownerName: null,
        phraseAliases: [],
        habitCounts: {},
        habitGiveMode: {},
        combatBandits: {},
        bowCalibration: {},
        utilityWeights: {
            share_food: 1.0,
            light_workplace: 1.0,
            coop_chop: 1.0,
        },
        learningHistory: [],
        playerFacts: {},
    };
}

function resolveSafeBrainPath(filePath, botName = null) {
    if (botName && !filePath) {
        return `./bots/${safeFileSegment(botName)}/global_brain.json`;
    }
    if (!filePath) return null;
    const raw = String(filePath);
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw)) {
        const seg = safeFileSegment(path.basename(path.dirname(raw)), 'HorizonBot');
        return `./bots/${seg}/global_brain.json`;
    }
    return raw;
}

export class GlobalBrain {
    constructor(opts = {}) {
        const resolved = resolveSafeBrainPath(opts.filePath || null, opts.botName || null);
        this.filePath = resolved;
        this.inMemoryOnly = Boolean(opts.inMemoryOnly ?? !resolved);
        this.debounceMs = opts.debounceMs ?? DEFAULT_SAVE_DEBOUNCE_MS;
        this._saveTimer = null;
        this._saving = false;
        this._writeChain = Promise.resolve();
        this.data = createEmptyBrainData();
    }

    loadSync() {
        if (this.inMemoryOnly || !this.filePath) return false;
        for (const p of [this.filePath, `${this.filePath}.bak`]) {
            try {
                if (!fs.existsSync(p)) continue;
                const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
                if (parsed && typeof parsed === 'object') {
                    this.data = {
                        ...createEmptyBrainData(),
                        ...parsed,
                        phraseAliases: Array.isArray(parsed.phraseAliases) ? parsed.phraseAliases : [],
                        habitCounts: parsed.habitCounts && typeof parsed.habitCounts === 'object' ? parsed.habitCounts : {},
                        habitGiveMode: parsed.habitGiveMode && typeof parsed.habitGiveMode === 'object' ? parsed.habitGiveMode : {},
                        combatBandits: parsed.combatBandits && typeof parsed.combatBandits === 'object' ? parsed.combatBandits : {},
                        bowCalibration: parsed.bowCalibration && typeof parsed.bowCalibration === 'object' ? parsed.bowCalibration : {},
                        utilityWeights: {
                            ...createEmptyBrainData().utilityWeights,
                            ...(parsed.utilityWeights || {}),
                        },
                        learningHistory: Array.isArray(parsed.learningHistory) ? parsed.learningHistory : [],
                        playerFacts: parsed.playerFacts && typeof parsed.playerFacts === 'object' && !Array.isArray(parsed.playerFacts) ? parsed.playerFacts : {},
                    };
                    this.sanitizeAliases();
                    return true;
                }
            } catch {
                // try .bak if primary is corrupted
            }
        }
        return false;
    }

    /** Санитарная очистка ошибочных алиасов (вопросы, самоссылки, короткие/системные). */
    sanitizeAliases() {
        if (!Array.isArray(this.data.phraseAliases)) {
            this.data.phraseAliases = [];
            return 0;
        }
        const before = this.data.phraseAliases.length;
        const badQuestionRe = /\?\s*$|^(?:почему|зачем|отчего|нафига|че\s+ты|чё\s+ты|у\s+тебя\s+есть|есть\s+ли|где\s+твой|где\s+тво[яи]|сколько|какой|какая|как\s+дела|кто\s+ты)(?:\s|$)/iu;
        this.data.phraseAliases = this.data.phraseAliases.filter(a => {
            if (!a || !a.normPattern || !a.targetTemplate) return false;
            if (a.normPattern.length < 3 || a.normPattern === '{N}') return false;
            if (String(a.targetTemplate).includes('$&')) return false;
            if (a.normPattern === normalizePhraseTemplate(a.targetTemplate).normPattern) return false;
            if (/^[!/]/.test(a.normPattern) || /^[!/]/.test(a.targetTemplate)) return false;
            if (badQuestionRe.test(String(a.targetTemplate).trim())) return false;
            if (a.source === 'correction' && badQuestionRe.test(String(a.normPattern).trim())) return false;
            if (a.source === 'correction' && !a.explicit && !isPlausibleCorrection(a.rawExample || a.normPattern, a.targetTemplate)) {
                return false;
            }
            return true;
        });
        if (Array.isArray(this.data.learningHistory)) {
            this.data.learningHistory = this.data.learningHistory.filter(h => {
                if (!h || h.kind !== 'alias') return true;
                if (h.source === 'correction' && (badQuestionRe.test(String(h.normPattern || '').trim()) || badQuestionRe.test(String(h.targetTemplate || '').trim()))) {
                    return false;
                }
                return true;
            });
        }
        const removed = before - this.data.phraseAliases.length;
        if (removed > 0) this.scheduleSave();
        return removed;
    }

    scheduleSave() {
        if (this.inMemoryOnly || !this.filePath || this._saveTimer) return;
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
        const doWrite = async () => {
            this._saving = true;
            try {
                await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
                try {
                    await fs.promises.access(this.filePath);
                    await fs.promises.copyFile(this.filePath, `${this.filePath}.bak`).catch(() => {});
                } catch {
                    // no previous file yet
                }
                const tmp = `${this.filePath}.tmp`;
                await fs.promises.writeFile(tmp, JSON.stringify(this.data, null, 2), 'utf8');
                await fs.promises.rename(tmp, this.filePath);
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
            const tmp = `${this.filePath}.tmp`;
            fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
            fs.renameSync(tmp, this.filePath);
            return true;
        } catch {
            return false;
        }
    }

    getOwnerName() {
        return this.data?.ownerName || null;
    }

    _ensurePlayerProfile(sender) {
        const key = String(sender || '').trim();
        if (!key) return null;
        if (!this.data.playerFacts || typeof this.data.playerFacts !== 'object' || Array.isArray(this.data.playerFacts)) {
            this.data.playerFacts = {};
        }
        if (!Object.hasOwn(this.data.playerFacts, key)) {
            const keys = Object.keys(this.data.playerFacts);
            if (keys.length >= 100) {
                let oldestKey = keys[0];
                let oldestAt = Number(this.data.playerFacts[oldestKey]?.updatedAt || 0);
                for (let i = 1; i < keys.length; i++) {
                    const at = Number(this.data.playerFacts[keys[i]]?.updatedAt || 0);
                    if (at < oldestAt) { oldestAt = at; oldestKey = keys[i]; }
                }
                delete this.data.playerFacts[oldestKey];
            }
            this.data.playerFacts[key] = { facts: [], moods: [], updatedAt: Date.now() };
        }
        const prof = this.data.playerFacts[key];
        if (!Array.isArray(prof.facts)) prof.facts = [];
        if (!Array.isArray(prof.moods)) prof.moods = [];
        return prof;
    }

    rememberPlayerFact(sender, fact) {
        const clean = String(fact || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        if (!clean || clean.length < 3) return false;
        const prof = this._ensurePlayerProfile(sender);
        if (!prof) return false;
        const low = clean.toLowerCase();
        if (prof.facts.some(f => f.toLowerCase() === low)) return false;
        prof.facts.push(clean);
        if (prof.facts.length > 20) prof.facts.shift();
        prof.updatedAt = Date.now();
        this.scheduleSave();
        return true;
    }

    recordPlayerMood(sender, mood) {
        const clean = String(mood || '').trim();
        if (!clean) return;
        const prof = this._ensurePlayerProfile(sender);
        if (!prof) return;
        prof.moods.push({ mood: clean, at: Date.now() });
        if (prof.moods.length > 10) prof.moods.shift();
        prof.updatedAt = Date.now();
        this.scheduleSave();
    }

    getPlayerFacts(sender) {
        const prof = this.data?.playerFacts?.[String(sender || '').trim()];
        return Array.isArray(prof?.facts) ? [...prof.facts] : [];
    }

    getPlayerProfileSummary(sender, maxChars = 140) {
        const prof = this.data?.playerFacts?.[String(sender || '').trim()];
        if (!prof) return '';
        const parts = [];
        if (Array.isArray(prof.facts) && prof.facts.length > 0) {
            parts.push(prof.facts.slice(-5).join('; '));
        }
        const lastMood = Array.isArray(prof.moods) && prof.moods.length > 0 ? prof.moods[prof.moods.length - 1]?.mood : null;
        if (lastMood && lastMood !== 'neutral') {
            parts.push(`настроение: ${lastMood}`);
        }
        return parts.join(' | ').slice(0, maxChars);
    }

    clear() {
        if (this._saveTimer) {
            clearTimeout(this._saveTimer);
            this._saveTimer = null;
        }
        this.data = createEmptyBrainData();
    }

    recordAlias(rawPhrase, targetCommand, opts = {}) {
        const { normPattern } = normalizePhraseTemplate(rawPhrase);
        const targetNorm = normalizePhraseTemplate(targetCommand);
        const targetTemplate = String(targetCommand || '').trim().replace(/\b\d+\b/g, (m) => (normPattern.includes('{N}') ? '{N}' : m));
        const BLOCKED_ALIAS_WORDS = new Set([
            'да', 'нет', 'ок', 'окей', 'стоп', 'пауза', 'помощь', 'хелп', 'help',
            'консоль', 'добыть', 'отмена', 'назад', 'вперед', 'вперёд', 'тут', 'там',
        ]);
        if (!normPattern || !targetTemplate || normPattern.length < 3) return null;
        if (/^(?:\d+|\{N\})(?:\s+(?:\d+|\{N\}))*$/.test(normPattern) || /^[/!]/.test(String(rawPhrase || '').trim())) return null;
        if (BLOCKED_ALIAS_WORDS.has(normPattern)) return null;
        if (normPattern === targetNorm.normPattern) return null;

        let rec = this.data.phraseAliases.find(a => a.normPattern === normPattern);
        if (rec) {
            rec.targetTemplate = opts.explicit ? String(targetCommand || '').trim() : targetTemplate;
            rec.hits = (rec.hits || 1) + 1;
            rec.weight = Math.min(1.0, (rec.weight || 0.7) + 0.15);
            rec.explicit = Boolean(rec.explicit || opts.explicit);
            rec.updatedAt = Date.now();
        } else {
            rec = {
                normPattern,
                rawExample: String(rawPhrase).trim().slice(0, 100),
                targetTemplate: opts.explicit ? String(targetCommand || '').trim() : targetTemplate,
                hits: 1,
                weight: opts.explicit ? 1.0 : 0.7,
                explicit: Boolean(opts.explicit),
                source: opts.source || 'correction',
                createdAt: Date.now(),
                updatedAt: Date.now(),
            };
            this.data.phraseAliases.push(rec);
            while (this.data.phraseAliases.length > 200) {
                let oldestIdx = 0;
                let oldestTs = Infinity;
                for (let i = 0; i < this.data.phraseAliases.length; i++) {
                    const ts = this.data.phraseAliases[i]?.updatedAt ?? this.data.phraseAliases[i]?.createdAt ?? 0;
                    if (ts < oldestTs) {
                        oldestTs = ts;
                        oldestIdx = i;
                    }
                }
                this.data.phraseAliases.splice(oldestIdx, 1);
            }
        }

        this.data.learningHistory.push({
            kind: 'alias',
            normPattern,
            targetTemplate: rec.targetTemplate,
            source: rec.source,
            at: Date.now(),
        });
        while (this.data.learningHistory.length > 50) {
            this.data.learningHistory.shift();
        }
        this.scheduleSave();
        return rec;
    }

    matchAlias(rawText, opts = {}) {
        const maxDepth = Math.max(1, Math.min(2, Number(opts.maxDepth) || 2));
        const visited = opts.visited instanceof Set ? opts.visited : new Set();
        if (this.data.phraseAliases.length === 0) return null;

        let curText = String(rawText || '');
        let matchedAlias = null;
        for (let depth = 0; depth < maxDepth; depth++) {
            const { normPattern, nums } = normalizePhraseTemplate(curText);
            if (!normPattern || visited.has(normPattern)) break;
            const rec = this.data.phraseAliases.find(a => a.normPattern === normPattern && (a.weight ?? 0.7) >= 0.5);
            if (!rec) break;
            visited.add(normPattern);
            let idx = 0;
            const nextText = rec.targetTemplate.replace(/\{N\}/g, () => String(nums[idx++] ?? 1));
            const nextNorm = normalizePhraseTemplate(nextText).normPattern;
            if (!nextText || nextNorm === normPattern || visited.has(nextNorm)) {
                matchedAlias = rec;
                curText = nextText;
                break;
            }
            matchedAlias = rec;
            curText = nextText;
        }
        return matchedAlias ? { rewriteText: curText, alias: matchedAlias } : null;
    }

    rollbackLastLearning() {
        const last = this.data.learningHistory.pop();
        if (!last) {
            return { ok: false, message: 'В памяти обучения пока нечего откатывать.' };
        }
        if (last.kind === 'alias') {
            this.data.phraseAliases = this.data.phraseAliases.filter(a => a.normPattern !== last.normPattern);
            this.scheduleSave();
            return {
                ok: true,
                removed: last,
                message: `Откатил обучение: забыл фразу «${last.normPattern}».`,
            };
        }
        if (last.kind === 'habit_count' && last.key) {
            delete this.data.habitCounts[last.key];
            this.scheduleSave();
            return { ok: true, removed: last, message: `Сбросил привычку по количеству (${last.key}).` };
        }
        this.scheduleSave();
        return { ok: true, removed: last, message: 'Откатил последнее правило обучения.' };
    }

    describeLearned() {
        const aliases = this.data.phraseAliases || [];
        const habitList = Object.entries(this.data.habitCounts || {}).filter(([, v]) => v?.autoCount > 0);
        if (aliases.length === 0 && habitList.length === 0) {
            return 'Пока нет выученных фраз и привычек. Исправь меня после непонятной команды или напиши «запомни команду: фраза = команда».';
        }
        const aPart = aliases.slice(-5).map(a => `«${a.rawExample || a.normPattern}» -> «${a.targetTemplate}»`).join('; ');
        const hPart = habitList.slice(-4).map(([k, v]) => `${k.split('::')[1] || k}=${v.autoCount}`).join(', ');
        const segments = [];
        if (aPart) segments.push(`Фразы (${aliases.length}): ${aPart}`);
        if (hPart) segments.push(`Привычки: ${hPart}`);
        return segments.join(' | ');
    }

    recordCountChoice(sender, block, count) {
        if (!sender || !block || !(count > 0)) return null;
        const key = `${String(sender)}::${String(block)}`;
        const rec = this.data.habitCounts[key] || { history: [], autoCount: null };
        rec.history.push(Math.round(count));
        if (rec.history.length > 10) rec.history.shift();

        const prevAuto = rec.autoCount;
        if (rec.history.length >= 3) {
            const last3 = rec.history.slice(-3);
            if (last3[0] === last3[1] && last3[1] === last3[2]) {
                rec.autoCount = last3[2];
            } else {
                const freq = new Map();
                for (const c of rec.history) freq.set(c, (freq.get(c) || 0) + 1);
                let topCount = null;
                let topHits = 0;
                for (const [c, hits] of freq.entries()) {
                    if (hits > topHits) {
                        topHits = hits;
                        topCount = c;
                    }
                }
                rec.autoCount = (topHits / rec.history.length) >= 0.75 ? topCount : null;
            }
        }
        if (rec.autoCount > 0 && rec.autoCount !== prevAuto) {
            if (!Array.isArray(this.data.learningHistory)) this.data.learningHistory = [];
            this.data.learningHistory.push({ kind: 'habit_count', key, autoCount: rec.autoCount, at: Date.now() });
            if (this.data.learningHistory.length > 50) this.data.learningHistory.shift();
        }
        this.data.habitCounts[key] = rec;
        this.scheduleSave();
        return rec;
    }

    getAutoHabitCount(sender, block) {
        if (!sender || !block) return null;
        const rec = this.data.habitCounts[`${String(sender)}::${String(block)}`];
        return rec?.autoCount > 0 ? rec.autoCount : null;
    }

    recordGiveModeChoice(sender, mode) {
        if (!sender || !['mine', 'console', 'inv'].includes(mode)) return null;
        const key = String(sender);
        const rec = this.data.habitGiveMode[key] || { history: [], autoMode: null };
        rec.history.push(mode);
        if (rec.history.length > 8) rec.history.shift();
        if (rec.history.length >= 3) {
            const last3 = rec.history.slice(-3);
            if (last3[0] === last3[1] && last3[1] === last3[2]) {
                rec.autoMode = last3[2];
            }
        }
        this.data.habitGiveMode[key] = rec;
        this.scheduleSave();
        return rec;
    }

    getAutoGiveMode(sender) {
        if (!sender) return null;
        return this.data.habitGiveMode[String(sender)]?.autoMode || null;
    }

    recordCombatOutcome(archetype = 'melee', hpLost = 0) {
        const key = String(archetype || 'melee');
        const prev = this.data.combatBandits[key] || { pulls: 0, emaLoss: 0, earlyBowBias: 0, extraKiteDist: 0 };
        const loss = Math.max(0, Number(hpLost) || 0);
        const pulls = (prev.pulls || 0) + 1;
        const emaLoss = prev.pulls > 0 ? prev.emaLoss * 0.7 + loss * 0.3 : loss;
        const extraKiteDist = emaLoss >= 6 ? 1.5 : (emaLoss >= 3 ? 0.75 : 0);
        const earlyBowBias = emaLoss >= 5 ? 1 : 0;
        this.data.combatBandits[key] = { pulls, emaLoss, earlyBowBias, extraKiteDist, updatedAt: Date.now() };
        this.scheduleSave();
        return this.data.combatBandits[key];
    }

    getCombatTacticAdjustments(archetype = 'melee') {
        const rec = this.data.combatBandits[String(archetype || 'melee')];
        return {
            earlyBowBias: rec?.earlyBowBias || 0,
            extraKiteDist: rec?.extraKiteDist || 0,
        };
    }

    getUtilityWeight(actionKey) {
        const v = this.data.utilityWeights?.[actionKey];
        return Number.isFinite(v) ? v : 1.0;
    }

    penalizeUtilityWeight(actionKey, factor = 0.45) {
        if (!actionKey) return 1.0;
        const cur = this.getUtilityWeight(actionKey);
        const next = Math.max(0.1, Math.min(1.5, cur * factor));
        this.data.utilityWeights[actionKey] = next;
        this.scheduleSave();
        return next;
    }

    reinforceUtilityWeight(actionKey, factor = 1.1) {
        if (!actionKey) return 1.0;
        const cur = this.getUtilityWeight(actionKey);
        const next = Math.max(0.1, Math.min(1.5, cur * factor));
        this.data.utilityWeights[actionKey] = next;
        this.scheduleSave();
        return next;
    }

    getBowMobCategory(mobOrCategory) {
        if (typeof mobOrCategory === 'string') return mobOrCategory || 'moving_default';
        const name = String(mobOrCategory?.name || '').toLowerCase();
        const isBaby = Boolean(mobOrCategory?.isBaby || mobOrCategory?.metadata?.[16]);
        if (isBaby && (name.includes('zombie') || name.includes('piglin') || name.includes('husk') || name.includes('drowned'))) {
            return 'baby_zombie';
        }
        if (name === 'skeleton' || name === 'stray' || name === 'bogged' || name === 'pillager') return 'skeleton';
        if (name === 'ghast') return 'ghast';
        if (name === 'blaze') return 'blaze';
        return 'moving_default';
    }

    getBowCalibration(mobOrCategory) {
        const cat = this.getBowMobCategory(mobOrCategory);
        if (!this.data.bowCalibration) this.data.bowCalibration = {};
        const rec = this.data.bowCalibration[cat];
        if (!rec || typeof rec !== 'object') {
            return { leadScale: 1.0, gravityBias: 0.0, hits: 0, misses: 0 };
        }
        return {
            leadScale: Number.isFinite(rec.leadScale) ? rec.leadScale : 1.0,
            gravityBias: Number.isFinite(rec.gravityBias) ? rec.gravityBias : 0.0,
            hits: Number(rec.hits) || 0,
            misses: Number(rec.misses) || 0,
        };
    }

    /**
     * Самообучение снайперского упреждения по факту попадания или промаха.
     * alongTrackError > 0 означает стрела пролетела позади бегущей цели -> увеличиваем leadScale.
     * alongTrackError < 0 означает стрела перелетела вперёд -> уменьшаем leadScale.
     * verticalError > 0 означает стрела прошла ниже цели -> увеличиваем gravityBias (поднимаем прицел).
     */
    recordBowShotOutcome(mobOrCategory, outcome = {}) {
        const cat = this.getBowMobCategory(mobOrCategory);
        if (!this.data.bowCalibration) this.data.bowCalibration = {};
        const cur = this.getBowCalibration(cat);
        const alpha = Number.isFinite(outcome.alpha) ? outcome.alpha : 0.08;
        let { leadScale, gravityBias, hits, misses } = cur;

        if (outcome.hit) {
            hits++;
        } else {
            misses++;
            const along = Number(outcome.alongTrackError || 0);
            if (Math.abs(along) > 0.1) {
                const deltaLead = Math.max(-0.18, Math.min(0.18, along * 0.22));
                leadScale = Math.max(0.65, Math.min(1.35, leadScale + alpha * deltaLead * 4));
            }
            const vert = Number(outcome.verticalError || 0);
            if (Math.abs(vert) > 0.1) {
                const deltaPitch = Math.max(-0.02, Math.min(0.02, vert * 0.015));
                gravityBias = Math.max(-0.04, Math.min(0.04, gravityBias + alpha * deltaPitch * 2));
            }
        }

        const updated = {
            leadScale: Number(leadScale.toFixed(4)),
            gravityBias: Number(gravityBias.toFixed(5)),
            hits,
            misses,
            updatedAt: Date.now(),
        };
        this.data.bowCalibration[cat] = updated;
        this.scheduleSave();
        return updated;
    }
}

export function getGlobalBrain(agentOrBot, opts = {}) {
    if (!agentOrBot) return new GlobalBrain({ inMemoryOnly: true, ...opts });
    if (agentOrBot._horizonGlobalBrain instanceof GlobalBrain) {
        if (agentOrBot.bot && !agentOrBot.bot._horizonGlobalBrain) {
            agentOrBot.bot._horizonGlobalBrain = agentOrBot._horizonGlobalBrain;
        }
        return agentOrBot._horizonGlobalBrain;
    }
    if (agentOrBot.bot?._horizonGlobalBrain instanceof GlobalBrain) {
        agentOrBot._horizonGlobalBrain = agentOrBot.bot._horizonGlobalBrain;
        return agentOrBot._horizonGlobalBrain;
    }
    const brain = new GlobalBrain({
        inMemoryOnly: opts.inMemoryOnly ?? (!opts.filePath && !opts.botName),
        ...opts,
    });
    agentOrBot._horizonGlobalBrain = brain;
    if (agentOrBot.bot) {
        agentOrBot.bot._horizonGlobalBrain = brain;
    }
    return brain;
}
