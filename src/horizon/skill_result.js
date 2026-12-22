// Единый структурированный контракт результатов навыков (SkillResult) для Horizon:
// - полностью заменяет хрупкий текстовый парсинг ошибок (FAILURE_FEEDBACK_RE)
// - прокидывается через ActionManager (toolResult) и agent._horizonLastSkillResult
// - сохраняет обратную совместимость с полями { ok, message, partial, count, status }

import { toolResult } from '../agent/tool_result.js';

export const SKILL_CODES = Object.freeze({
    OK: 'OK',
    PARTIAL: 'PARTIAL',
    MISSING_TOOL: 'MISSING_TOOL',
    MISSING_INGREDIENTS: 'MISSING_INGREDIENTS',
    MISSING_ITEM: 'MISSING_ITEM',
    MISSING_FUEL: 'MISSING_FUEL',
    MISSING_FURNACE: 'MISSING_FURNACE',
    NO_PATH: 'NO_PATH',
    FLUID_HAZARD: 'FLUID_HAZARD',
    INV_FULL: 'INV_FULL',
    LOW_HP: 'LOW_HP',
    WRONG_DIMENSION: 'WRONG_DIMENSION',
    NOT_FOUND: 'NOT_FOUND',
    NO_PERMISSION: 'NO_PERMISSION',
    STAGNATION: 'STAGNATION',
    INTERRUPTED: 'INTERRUPTED',
    INVALID_ARGS: 'INVALID_ARGS',
    BLOCKED: 'BLOCKED',
    UNSAFE: 'UNSAFE',
    TIMEOUT: 'TIMEOUT',
    FAILED: 'FAILED',
});

export function inferFailureCode(message = '', fallback = SKILL_CODES.FAILED) {
    const msg = String(message || '');
    if (!msg) return fallback;
    if (/(?:недостаточно прав|нет прав|сервер запретил|использование читов|\/op)/iu.test(msg)) {
        return SKILL_CODES.NO_PERMISSION;
    }
    if (/(?:другом измерении|незере|крае|обычном мире|встречаются только в|добываются только)/iu.test(msg)) {
        return SKILL_CODES.WRONG_DIMENSION;
    }
    if (/(?:кирк|топор|удочк|инструмент|нужна\s+подходящая|нужен\s+.*инструмент)/iu.test(msg)) {
        return SKILL_CODES.MISSING_TOOL;
    }
    if (/не хватает|не удалось добыть всё для крафта|не знаю рецепт/iu.test(msg)) {
        return SKILL_CODES.MISSING_INGREDIENTS;
    }
    if (/(?:топлив|угл|печи и топлива)/iu.test(msg)) {
        return SKILL_CODES.MISSING_FUEL;
    }
    if (/(?:вода|лава|жидкост)/iu.test(msg)) {
        return SKILL_CODES.FLUID_HAZARD;
    }
    if (/(?:переполнен|нет места|инвентар)/iu.test(msg)) {
        return SKILL_CODES.INV_FULL;
    }
    if (/(?:застря|остановил|путь перекрыт|не получается|тупик|осцилл)/iu.test(msg)) {
        return SKILL_CODES.NO_PATH;
    }
    if (/(?:не найден|не нашёл|не найдено|рядом нет|больше не найдено|пуст|не встретилась|не виден)/iu.test(msg)) {
        return SKILL_CODES.NOT_FOUND;
    }
    return fallback;
}

/**
 * Создаёт нормализованный SkillResult.
 */
export function makeSkillResult(input = {}) {
    if (typeof input === 'boolean') {
        const ok = input;
        return {
            ok,
            code: ok ? SKILL_CODES.OK : SKILL_CODES.FAILED,
            recoverable: !ok,
            detail: null,
            progress: null,
            messageRu: '',
            message: '',
        };
    }

    const raw = input && typeof input === 'object' ? input : { ok: Boolean(input) };
    const ok = Boolean(raw.ok);
    const partial = Boolean(raw.partial);
    const messageRu = String(raw.messageRu ?? raw.message ?? '');
    const code = raw.code || (
        ok
            ? SKILL_CODES.OK
            : (partial ? SKILL_CODES.PARTIAL : inferFailureCode(messageRu, SKILL_CODES.FAILED))
    );
    const recoverable = raw.recoverable !== undefined
        ? Boolean(raw.recoverable)
        : (!ok && code !== SKILL_CODES.WRONG_DIMENSION && code !== SKILL_CODES.NO_PERMISSION && code !== SKILL_CODES.INVALID_ARGS);

    const progress = raw.progress ?? (
        raw.count != null || raw.goal != null
            ? { done: Number(raw.count ?? 0), total: raw.goal != null ? Number(raw.goal) : null }
            : null
    );

    return {
        ...raw,
        ok,
        code,
        recoverable,
        detail: raw.detail ?? null,
        progress,
        messageRu,
        message: raw.message ?? messageRu,
    };
}

/**
 * Преобразует SkillResult в объект для ActionManager (`toolResult`).
 */
export function toToolResult(skillRes, fallbackText = '') {
    const norm = makeSkillResult(skillRes);
    const text = norm.messageRu || String(fallbackText || '');
    const status = norm.ok
        ? 'ok'
        : (norm.partial
            ? 'partial'
            : (norm.code === SKILL_CODES.INTERRUPTED
                ? 'cancelled'
                : (norm.code === SKILL_CODES.NO_PATH || norm.code === SKILL_CODES.FLUID_HAZARD || norm.code === SKILL_CODES.NO_PERMISSION
                    ? 'blocked'
                    : 'failed')));
    return toolResult(status, text, norm.code, { skillResult: norm });
}

/**
 * Выполняет promise с таймаутом и гарантированным clearTimeout в finally (без утечки таймеров в V8).
 */
export function withTimeout(promise, ms, onTimeout = null) {
    let timer = null;
    const timeoutPromise = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            timer = null;
            if (typeof onTimeout === 'function') {
                try {
                    const out = onTimeout(resolve, reject);
                    if (out !== undefined || onTimeout.length < 2) {
                        resolve(out);
                    }
                } catch (err) {
                    reject(err);
                }
            } else {
                reject(new Error('timeout'));
            }
        }, Math.max(0, Number(ms) || 0));
        timer?.unref?.();
    });
    return Promise.race([Promise.resolve(promise), timeoutPromise]).finally(() => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    });
}

/**
 * Санитизирует имя бота/идентификатор для безопасного построения путей на диске (защита от Path Traversal).
 */
export function safeFileSegment(name, fallback = 'HorizonBot') {
    const clean = String(name ?? '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 64);
    return clean || fallback;
}

/**
 * Санитизирует строковый аргумент перед подстановкой в !command("...") (защита от Command Injection).
 */
export function escapeCmdArg(raw, opts = {}) {
    const maxLen = opts.maxLen ?? 120;
    let clean = String(raw ?? '')
        .replace(/[\r\n\0\t]+/g, ' ')
        .replace(/["\\]/g, '');
    if (!opts.allowSelectorBang) {
        clean = clean.replace(/![a-zA-Z_][a-zA-Z0-9_]*/g, '');
    }
    return clean.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}
