// Наблюдаемость, Flight Recorder («Чёрный ящик» мыслей/событий), JSONL-телеметрия и генератор отчёта сессии:
// - буферизованная асинхронная запись JSONL (сброс раз в 4 с) и авторотация на 5 МБ
// - счётчики: задачи (ok/fail), откаты сервера (RUBBERBAND), GHOST_BLOCK, STUCK, COMBAT_FRAME, PERF_SPIKE > 25мс
// - генератор человекочитаемого отчёта ./logs/horizon_session_report_<safeBotName>.txt

import fs from 'node:fs';
import path from 'node:path';
import { safeFileSegment } from './skill_result.js';

export { safeFileSegment };

export const DEFAULT_TELEMETRY_CAPACITY = 100;
export const DEFAULT_ROTATE_BYTES = 5 * 1024 * 1024;
export const DEFAULT_FLUSH_INTERVAL_MS = 4000;

export const FLIGHT_EVENT_TYPES = Object.freeze({
    THOUGHT: 'THOUGHT',
    RUBBERBAND: 'RUBBERBAND',
    GHOST_BLOCK: 'GHOST_BLOCK',
    STUCK: 'STUCK',
    COMBAT_FRAME: 'COMBAT_FRAME',
    PERF_SPIKE: 'PERF_SPIKE',
});

function resolveSafePath(filePath, defaultDir, defaultName) {
    if (!filePath) return null;
    const raw = String(filePath);
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw)) {
        const ext = path.extname(raw) || path.extname(defaultName);
        const base = safeFileSegment(path.basename(raw, ext), path.basename(defaultName, ext));
        return path.join(defaultDir, `${base}${ext}`);
    }
    return raw;
}

export class DecisionLogger {
    constructor(opts = {}) {
        this.capacity = Math.max(10, Number(opts.capacity) || DEFAULT_TELEMETRY_CAPACITY);
        const resolvedPath = opts.botName && !opts.filePath
            ? `./logs/horizon-${safeFileSegment(opts.botName)}.jsonl`
            : resolveSafePath(opts.filePath || null, './logs', 'horizon.jsonl');
        this.inMemoryOnly = opts.inMemoryOnly ?? !resolvedPath;
        this.filePath = resolvedPath;
        this.maxBytes = opts.maxBytes || DEFAULT_ROTATE_BYTES;
        this.flushIntervalMs = opts.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS;
        this.startedAt = Date.now();
        this.events = [];
        this.thoughts = [];
        this.issues = [];
        this.stats = {
            tasksOk: 0,
            tasksFail: 0,
            rubberbands: 0,
            ghostBlocks: 0,
            stucks: 0,
            perfSpikes: 0,
        };
        this._pendingLines = [];
        this._pendingEntries = [];
        this._flushTimer = null;
        this._writeChain = Promise.resolve();
        this._dirReady = false;
    }

    log(eventType, payload = {}) {
        const now = Date.now();
        const entry = {
            ts: new Date(now).toISOString(),
            at: now,
            type: eventType,
            ...payload,
        };
        this.events.push(entry);
        while (this.events.length > this.capacity) {
            this.events.shift();
        }

        if (eventType === 'skill_done') {
            if (payload.ok) this.stats.tasksOk++;
            else this.stats.tasksFail++;
        } else if (eventType === FLIGHT_EVENT_TYPES.RUBBERBAND) {
            this.stats.rubberbands++;
        } else if (eventType === FLIGHT_EVENT_TYPES.GHOST_BLOCK) {
            this.stats.ghostBlocks++;
        } else if (eventType === FLIGHT_EVENT_TYPES.STUCK) {
            this.stats.stucks++;
        } else if (eventType === FLIGHT_EVENT_TYPES.PERF_SPIKE) {
            this.stats.perfSpikes++;
        }

        if (eventType === FLIGHT_EVENT_TYPES.THOUGHT) {
            this.thoughts.push(entry);
            while (this.thoughts.length > 30) this.thoughts.shift();
        }

        const isIssue =
            eventType === FLIGHT_EVENT_TYPES.RUBBERBAND ||
            eventType === FLIGHT_EVENT_TYPES.GHOST_BLOCK ||
            eventType === FLIGHT_EVENT_TYPES.STUCK ||
            eventType === FLIGHT_EVENT_TYPES.PERF_SPIKE ||
            (eventType === 'skill_done' && payload.ok === false) ||
            (eventType === FLIGHT_EVENT_TYPES.COMBAT_FRAME && (payload.aborted || (payload.hpLost || 0) > 0));
        if (isIssue) {
            this.issues.push(entry);
            while (this.issues.length > 30) this.issues.shift();
        }

        if (!this.inMemoryOnly && this.filePath) {
            this._pendingEntries.push(entry);
            if (this._pendingEntries.length >= 25) {
                this.flush().catch(() => {});
            } else {
                this._scheduleFlush();
            }
        }
        return entry;
    }

    thought(message, detail = {}) {
        return this.log(FLIGHT_EVENT_TYPES.THOUGHT, { message, ...detail });
    }

    recordPerfSpan(label, durationMs, meta = {}) {
        const ms = Number(durationMs);
        if (!Number.isFinite(ms) || ms <= 25) return null;
        return this.log(FLIGHT_EVENT_TYPES.PERF_SPIKE, {
            label,
            durationMs: Math.round(ms * 100) / 100,
            ...meta,
        });
    }

    _scheduleFlush() {
        if (this._flushTimer || this.inMemoryOnly || !this.filePath) return;
        this._flushTimer = setTimeout(() => {
            this._flushTimer = null;
            this.flush().catch(() => {});
        }, this.flushIntervalMs);
        this._flushTimer?.unref?.();
    }

    flush() {
        if (this._flushTimer) {
            clearTimeout(this._flushTimer);
            this._flushTimer = null;
        }
        if (this.inMemoryOnly || !this.filePath || (this._pendingEntries.length === 0 && this._pendingLines.length === 0)) {
            return this._writeChain;
        }
        const entries = this._pendingEntries.splice(0, this._pendingEntries.length);
        const rawLines = this._pendingLines.splice(0, this._pendingLines.length);
        this._writeChain = this._writeChain.then(async () => {
            try {
                const safeEntryLine = (e) => {
                    try { return `${JSON.stringify(e)}\n`; } catch { return `${JSON.stringify({ type: e?.type || 'log', at: e?.at || Date.now(), err: 'unserializable' })}\n`; }
                };
                const batch = rawLines.join('') + entries.map(safeEntryLine).join('');
                if (!batch) return;
                if (!this._dirReady) {
                    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true });
                    this._dirReady = true;
                }
                try {
                    const st = await fs.promises.stat(this.filePath);
                    if (st.size >= this.maxBytes) {
                        await fs.promises.rm(`${this.filePath}.1`, { force: true }).catch(() => {});
                        await fs.promises.rename(this.filePath, `${this.filePath}.1`).catch(() => {});
                    }
                } catch {
                    // file does not exist yet
                }
                await fs.promises.appendFile(this.filePath, batch, 'utf8');
            } catch {
                // ignore telemetry disk errors
            }
        });
        return this._writeChain;
    }

    getRecentProblemsSummary(windowMs = 300_000, now = Date.now()) {
        const cutoff = now - windowMs;
        const recent = this.issues.filter(i => (i.at || 0) >= cutoff);
        if (recent.length === 0) {
            return 'За последние 5 минут сбоев и фризов не зафиксировано.';
        }
        const top = recent.slice(-3).map(i => {
            const p = i.pos ? `[${Math.round(i.pos.x)},${Math.round(i.pos.y)},${Math.round(i.pos.z)}]` : '';
            const extra = i.durationMs ? `${i.durationMs}мс` : (i.reason || i.code || i.label || i.cmd || '');
            return `${i.type}${p ? `@${p}` : ''}${extra ? `(${extra})` : ''}`;
        });
        return `Проблемы за 5 мин (${recent.length}): ${top.join('; ')}`;
    }

    getRecent(limit = 20) {
        return this.events.slice(-Math.max(1, Number(limit) || 20));
    }

    clear() {
        if (this._flushTimer) {
            clearTimeout(this._flushTimer);
            this._flushTimer = null;
        }
        this._pendingLines.length = 0;
        this._pendingEntries.length = 0;
        this.events = [];
        this.thoughts = [];
        this.issues = [];
        this.stats = {
            tasksOk: 0,
            tasksFail: 0,
            rubberbands: 0,
            ghostBlocks: 0,
            stucks: 0,
            perfSpikes: 0,
        };
    }
}

export function getDecisionLogger(agentOrBot, opts = {}) {
    if (!agentOrBot) return new DecisionLogger({ inMemoryOnly: true, ...opts });
    if (agentOrBot._horizonDecisionLogger instanceof DecisionLogger) {
        const existing = agentOrBot._horizonDecisionLogger;
        if (existing.inMemoryOnly && opts.inMemoryOnly !== true && (opts.filePath || opts.botName)) {
            existing.inMemoryOnly = false;
            existing.filePath = opts.filePath || path.resolve(process.cwd(), 'logs', `horizon-${safeFileSegment(opts.botName)}.jsonl`);
        }
        if (agentOrBot.bot && !agentOrBot.bot._horizonDecisionLogger) {
            agentOrBot.bot._horizonDecisionLogger = existing;
        }
        return existing;
    }
    if (agentOrBot.bot?._horizonDecisionLogger instanceof DecisionLogger) {
        agentOrBot._horizonDecisionLogger = agentOrBot.bot._horizonDecisionLogger;
        return agentOrBot._horizonDecisionLogger;
    }
    const logger = new DecisionLogger({
        inMemoryOnly: opts.inMemoryOnly ?? (!opts.filePath && !opts.botName),
        ...opts,
    });
    agentOrBot._horizonDecisionLogger = logger;
    if (agentOrBot.bot) {
        agentOrBot.bot._horizonDecisionLogger = logger;
    }
    return logger;
}

/**
 * Компактная диагностическая сводка (<= 220 символов) для команды «дебаг».
 */
export function formatDebugSummary(agent, state = null, wm = null, logger = null) {
    const bot = agent?.bot;
    const fin = state?.activeFiniteTask ? 1 : 0;
    const susp = state?.suspendedFiniteTasks?.length || 0;
    const stand = state?.standingTask ? 1 : 0;
    const eb = bot?._horizonEdgeBlacklist;
    const blCount = (eb?.edges?.size || 0) + (eb?.cells?.size || 0);
    const chestsCount = wm?.data?.containers ? Object.keys(wm.data.containers).length : 0;
    const trigCount = agent?._horizonTriggersState?.rules?.length || 0;
    const perCount = agent?._horizonTriggersState?.intervals?.size || 0;
    const lastCode = agent?._horizonLastSkillResult?.code || 'NONE';
    const evCount = logger?.events?.length ?? 0;

    const held = bot?.heldItem;
    let durText = 'инстр:—';
    if (held?.name) {
        if (held.maxDurability != null) {
            const rem = Math.max(0, held.maxDurability - (held.durabilityUsed || 0));
            durText = `${held.name}:${rem}/${held.maxDurability}`;
        } else {
            durText = held.name;
        }
    }

    const raw = `Дебаг: задачи[акт=${fin},стек=${susp},фон=${stand}] | ЧС=${blCount} | сунд=${chestsCount} | прав=${trigCount}+${perCount} | код=${lastCode} | лог=${evCount} | ${durText}`;
    return raw.length > 220 ? `${raw.slice(0, 217)}...` : raw;
}

/**
 * Генерирует человекочитаемый отчёт сессии («Чёрный ящик») и при необходимости сохраняет в ./logs/.
 */
export async function generateSessionReport(agent, opts = {}) {
    const logger = getDecisionLogger(agent);
    const safeBot = safeFileSegment(agent?.name || agent?.bot?.username || 'HorizonBot');
    const wm = agent?._horizonWorldMemory || agent?.bot?._horizonWorldMemory || null;
    const mem = process.memoryUsage?.() || {};
    const rssMb = Math.round((mem.rss || 0) / (1024 * 1024));
    const heapMb = Math.round((mem.heapUsed || 0) / (1024 * 1024));
    const elapsedSec = Math.max(1, Math.round((Date.now() - (logger.startedAt || Date.now())) / 1000));
    const worldLabel = wm?.data?.label ? `${wm.data.label} (${wm.activeWorldId || 'default'})` : (wm?.activeWorldId || 'default');

    const topIssues = logger.issues.slice(-10).map((it, idx) => {
        const posStr = it.pos ? `[${Math.round(it.pos.x)}, ${Math.round(it.pos.y)}, ${Math.round(it.pos.z)}]` : '[?]';
        const reason = it.reason || it.code || it.label || it.message || it.cmd || '—';
        const dur = it.durationMs ? ` (${it.durationMs} мс)` : '';
        return `${idx + 1}. [${it.ts}] ${it.type} @ ${posStr}: ${reason}${dur}`;
    });

    const lastThoughts = logger.thoughts.slice(-20).map((th, idx) =>
        `${idx + 1}. [${th.ts}] ${th.message || th.type}${th.detail ? ` | ${JSON.stringify(th.detail)}` : ''}`
    );

    const lines = [
        `HORIZON BOT — ОТЧЁТ СЕССИИ («ЧЁРНЫЙ ЯЩИК»)`,
        `Бот: ${safeBot} | Дата: ${new Date().toISOString()}`,
        `Длительность сессии: ${elapsedSec} с | Мир (WorldFingerprint): ${worldLabel}`,
        `Память процесса: RSS=${rssMb} МБ, HeapUsed=${heapMb} МБ`,
        `================================================================`,
        `СЧЁТЧИКИ:`,
        `- Задачи: успешно=${logger.stats.tasksOk}, сбоев=${logger.stats.tasksFail}`,
        `- Откаты сервера (RUBBERBAND): ${logger.stats.rubberbands}`,
        `- Фантомные блоки (GHOST_BLOCK): ${logger.stats.ghostBlocks}`,
        `- Застревания (STUCK): ${logger.stats.stucks}`,
        `- Пики CPU (PERF_SPIKE > 25 мс): ${logger.stats.perfSpikes}`,
        `================================================================`,
        `ТОП-10 ПРОБЛЕМНЫХ МОМЕНТОВ:`,
        ...(topIssues.length ? topIssues : ['(проблем не зафиксировано)']),
        `================================================================`,
        `ПОСЛЕДНИЕ 20 МЫСЛЕЙ (THOUGHT):`,
        ...(lastThoughts.length ? lastThoughts : ['(мыслей пока нет)']),
        '',
    ];
    const reportText = lines.join('\n');

    let savedPath = null;
    const shouldWrite = !logger.inMemoryOnly && opts.inMemoryOnly !== true && opts.save !== false;
    if (shouldWrite) {
        savedPath = resolveSafePath(
            opts.filePath || `./logs/horizon_session_report_${safeBot}.txt`,
            './logs',
            `horizon_session_report_${safeBot}.txt`
        );
        try {
            await logger.flush();
            await fs.promises.mkdir(path.dirname(savedPath), { recursive: true });
            await fs.promises.writeFile(savedPath, reportText, 'utf8');
        } catch {
            savedPath = null;
        }
    }

    const recentBrief = logger.getRecentProblemsSummary(300_000);
    const summaryRu = savedPath
        ? `${recentBrief} Отчёт сохранён: ${savedPath}`
        : recentBrief;

    return {
        ok: true,
        filePath: savedPath,
        summaryRu,
        reportText,
        stats: { ...logger.stats },
    };
}

/**
 * Сохраняет отдельный краш-дамп при критическом сбое/падении процесса (не затирается при рестарте).
 */
export function saveCrashReportSync(agent, reason = 'Unknown error', err = null, opts = {}) {
    const logger = getDecisionLogger(agent);
    const errText = err ? (err.stack || err.message || String(err)) : String(reason || '');
    logger.log('FATAL_ERROR', { reason: String(reason || '').slice(0, 200), message: errText.slice(0, 400) });
    if (logger.inMemoryOnly || opts.inMemoryOnly === true) return null;

    const safeBot = safeFileSegment(agent?.name || agent?.bot?.username || 'HorizonBot');
    const crashPath = resolveSafePath(
        opts.filePath || `./logs/horizon_last_crash_${safeBot}.txt`,
        './logs',
        `horizon_last_crash_${safeBot}.txt`
    );
    const lastIssues = logger.issues.slice(-10).map((it, idx) =>
        `${idx + 1}. [${it.ts}] ${it.type}: ${it.reason || it.message || it.code || '—'}`
    );
    const lastThoughts = logger.thoughts.slice(-15).map((th, idx) =>
        `${idx + 1}. [${th.ts}] ${th.message || th.type}`
    );
    const content = [
        `HORIZON BOT — CRASH REPORT`,
        `Bot: ${safeBot} | Date: ${new Date().toISOString()}`,
        `Reason: ${reason}`,
        `Error: ${errText}`,
        `================================================================`,
        `LAST ISSUES:`,
        ...(lastIssues.length ? lastIssues : ['(none)']),
        `================================================================`,
        `LAST THOUGHTS:`,
        ...(lastThoughts.length ? lastThoughts : ['(none)']),
        '',
    ].join('\n');
    try {
        fs.mkdirSync(path.dirname(crashPath), { recursive: true });
        fs.writeFileSync(crashPath, content, 'utf8');
        return crashPath;
    } catch {
        return null;
    }
}
