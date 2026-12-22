// Условные правила, циклы («пока не») и периодические триггеры («каждые N», «если ...») для Horizon:
// - не требует усложнения базового парсера (работает перед splitChain)
// - таймеры помечены .unref?.() и полностью очищаются в clearTriggerTimers()

import { ruLabel } from './mc_ru_dict.js';
import { extractExplicitCount, normalizeRu } from './nlp/command_catalog.js';
import { getDecisionLogger } from './telemetry.js';
import { isBotBusyForBackgroundAction } from './companion_ai.js';
import { getWorldMemory } from './world_memory.js';

const triggerStateMap = new WeakMap();

export function getTriggerState(agent) {
    if (!agent) {
        return { rules: [], intervals: new Set(), periodicMeta: [], whileGen: 0 };
    }
    let st = triggerStateMap.get(agent);
    if (!st) {
        st = { rules: [], intervals: new Set(), periodicMeta: [], whileGen: 0 };
        triggerStateMap.set(agent, st);
    }
    agent._horizonTriggersState = st;
    return st;
}

export function clearTriggerTimers(agent, { clearRules = false } = {}) {
    if (!agent) return;
    const st = getTriggerState(agent);
    for (const timer of st.intervals) {
        try {
            clearInterval(timer);
        } catch {
            // ignore
        }
    }
    st.intervals.clear();
    st.periodicMeta = [];
    st.whileGen++;
    if (clearRules) {
        st.rules = [];
    }
}

const CONDITION_SPECS = [
    {
        key: 'night',
        label: 'наступит ночь',
        re: /(?:наступ\p{L}*\s+ноч|стемне\p{L}*|будет\s+ноч|ночь)/u,
        check: (bot) => {
            const tod = Number(bot?.time?.timeOfDay ?? 0);
            return tod >= 12540 && tod <= 23450;
        },
    },
    {
        key: 'rain',
        label: 'пойдёт дождь',
        re: /(?:пойдет\s+дожд|дожд|гроз)/u,
        check: (bot) => Boolean(bot?.isRaining),
    },
    {
        key: 'inv_full',
        label: 'инвентарь заполнится',
        re: /(?:инвентар\p{L}*\s+(?:заполн|полн|забит)|нет\s+места|мало\s+места)/u,
        check: (bot) => {
            if (!bot?.inventory) return false;
            if (typeof bot.inventory.emptySlotCount === 'function') {
                return bot.inventory.emptySlotCount() <= 2;
            }
            const used = bot.inventory.items?.()?.length ?? 0;
            return (36 - used) <= 2;
        },
    },
    {
        key: 'low_hp',
        label: 'мало здоровья',
        re: /(?:мало\s+(?:хп|здоров|hp)|хп\s*(?:ниже|меньше)|ранен)/u,
        check: (bot) => (bot?.health ?? 20) <= 10,
    },
    {
        key: 'hungry',
        label: 'проголодаешься',
        re: /(?:проголода|голод|мало\s+еды|сытост)/u,
        check: (bot) => (bot?.food ?? 20) <= 12,
    },
];

function matchEventCondition(condText) {
    const norm = normalizeRu(condText);
    for (const spec of CONDITION_SPECS) {
        if (spec.re.test(norm)) return spec;
    }
    return null;
}

/**
 * Разбирает условные правила, циклы «пока не» и периодические команды перед splitChain.
 * Возвращает { handled: true, actions } или null.
 */
export function parseTriggerOrLoopCommand(rawText, sender, bot, agent, deps = {}) {
    const text = String(rawText || '').trim();
    if (!text) return null;
    const low = normalizeRu(text);
    const st = getTriggerState(agent);

    // 1. Список и очистка правил
    if (/^(?:список\s+правил|мои\s+правила|активные\s+правила|триггеры|правила)$/u.test(low)) {
        if (st.rules.length === 0 && st.periodicMeta.length === 0) {
            return { handled: true, actions: [{ type: 'reply', text: 'Активных авто-правил и периодических задач сейчас нет.' }] };
        }
        const parts = [
            ...st.rules.map((r, i) => `${i + 1}) если ${r.conditionLabel} -> ${r.actionText}`),
            ...st.periodicMeta.map((p, i) => `П${i + 1}) каждые ${p.intervalLabel} -> ${p.actionText}`),
        ];
        return { handled: true, actions: [{ type: 'reply', text: `Правила (${parts.length}): ${parts.join('; ')}.` }] };
    }

    if (/^(?:удали|очисти|сбрось|отключи)\s+(?:все\s+)?правила$/u.test(low)) {
        if (deps.role && deps.role !== 'owner') {
            return { handled: true, aclDenied: true, actions: [{ type: 'reply', text: 'Очищать авто-правила может только хозяин.' }] };
        }
        clearTriggerTimers(agent, { clearRules: true });
        return { handled: true, actions: [{ type: 'reply', text: 'Все авто-правила и таймеры очищены.' }] };
    }

    // 2. Цикл "пока не наберёшь / не будет <N>" и "пока не скажу стоп"
    const untilMatch = text.match(/^(.+?)[,\s]+пока\s+не\s+(.+)$/iu);
    if (untilMatch) {
        const leftActionText = untilMatch[1].replace(/,\s*$/, '').trim();
        const condRaw = untilMatch[2].trim();
        const condNorm = normalizeRu(condRaw);
        const parsedInner = deps.parseSingle?.(leftActionText, sender, bot);

        if (/^(?:скажу\s+стоп|остановлю|хватит|надоест|прекращу)/u.test(condNorm)) {
            if (!parsedInner || ['reply', 'suggest'].includes(parsedInner.type)) return null;
            return {
                handled: true,
                actions: [{
                    type: 'repeatUntilStop',
                    innerAction: parsedInner,
                    rawActionText: leftActionText,
                    maxIters: 20,
                    ack: `Запускаю циклически («${leftActionText}»), пока не скажешь «стоп».`,
                }],
            };
        }

        if (parsedInner && (parsedInner.type === 'collectSmart' || parsedInner.type === 'collectAndDeliver' || parsedInner.type === 'collectAndStore' || parsedInner.type === 'askCount')) {
            const targetTotal = extractExplicitCount(condNorm);
            if (targetTotal != null && parsedInner.block) {
                const currentCount = typeof deps.countItem === 'function'
                    ? deps.countItem(bot, parsedInner.block)
                    : 0;
                const remaining = targetTotal - currentCount;
                if (remaining <= 0) {
                    return {
                        handled: true,
                        actions: [{
                            type: 'reply',
                            text: `У меня уже есть ${currentCount}/${targetTotal} (${ruLabel(parsedInner.block)}).`,
                        }],
                    };
                }
                const actionType = parsedInner.type === 'askCount' ? parsedInner.actionType : parsedInner.type;
                const ack = actionType === 'collectAndDeliver'
                    ? `Добываю ${ruLabel(parsedInner.block)} до ${targetTotal} шт. (осталось ${remaining} шт.) и несу ${sender}.`
                    : (actionType === 'collectAndStore'
                        ? `Добываю ${ruLabel(parsedInner.block)} до ${targetTotal} шт. (осталось ${remaining} шт.) и кладу в сундук.`
                        : `Добываю ${ruLabel(parsedInner.block)} до ${targetTotal} шт. (уже ${currentCount}, осталось ${remaining} шт.).`);
                return {
                    handled: true,
                    actions: [{
                        type: actionType,
                        block: parsedInner.block,
                        count: remaining,
                        sender: parsedInner.sender || sender,
                        targetTotal,
                        ack,
                    }],
                };
            }
        }
    }

    // 3.0. Гео-триггер «как придём домой / вернёмся на базу — <команда>» с гистерезисом 24 -> 36 -> 20
    const homeGeoMatch = text.match(/^(?:как|когда)\s+(?:прид[её]м|верн[её]мся|добер[её]мся|придем|вернемся)\s+(?:домой|на\s+базу)(?:\s*[—\-:,]\s*|\s+то\s+|\s+)(.+)$/iu);
    if (homeGeoMatch) {
        const actionText = homeGeoMatch[1].replace(/^то\s+/iu, '').trim();
        const wm = bot ? getWorldMemory(bot) : null;
        const homePlace =
            agent?.memory_bank?.recallPlace?.('дом') ||
            agent?.memory_bank?.recallPlace?.('база') ||
            wm?.getPlace?.('дом') ||
            wm?.getPlace?.('база') ||
            deps.homePos ||
            null;
        if (!homePlace) {
            return {
                handled: true,
                actions: [{
                    type: 'reply',
                    text: 'Я пока не знаю, где дом/база — сначала сохрани точку командой «запомни дом».',
                }],
            };
        }
        const hx = Array.isArray(homePlace) ? homePlace[0] : homePlace.x;
        const hy = Array.isArray(homePlace) ? homePlace[1] : homePlace.y;
        const hz = Array.isArray(homePlace) ? homePlace[2] : homePlace.z;
        const curPos = bot?.entity?.position;
        const curDist = curPos ? Math.hypot(curPos.x - hx, curPos.z - hz) : Infinity;
        const initiallyArmed = curDist > 24;
        const rule = {
            id: `geo_home:${Date.now()}:${st.rules.length}`,
            kind: 'geo_home',
            conditionKey: 'geo_home',
            conditionLabel: 'вернёмся домой',
            homePos: { x: hx, y: hy, z: hz },
            armed: initiallyArmed,
            enterDist: 20,
            armDist: 36,
            actionText,
            sender,
            cooldownMs: 15_000,
            lastFiredAt: 0,
            wasActive: false,
            oneShot: true,
        };
        if (deps.role === 'guest') {
            return { handled: true, aclDenied: true, actions: [{ type: 'reply', text: 'Добавлять авто-правила может только хозяин или союзник.' }] };
        }
        st.rules.push(rule);
        return {
            handled: true,
            actions: [{
                type: 'reply',
                text: initiallyArmed
                    ? `Запомнил: как вернёмся домой (<= 20 бл.) — выполню «${actionText}».`
                    : `Запомнил: сейчас мы уже дома — взведу триггер после отхода (> 36 бл.) и выполню «${actionText}» по возвращении.`,
            }],
        };
    }

    // 3. Событийные правила "если / когда <условие>, [то] <действие>"
    const eventMatch = text.match(/^(?:если|когда)\s+(.+?)(?:\s*[—\-:,]\s*|\s+то\s+)(.+)$/iu);
    if (eventMatch) {
        const condText = eventMatch[1].trim();
        let actionText = eventMatch[2].replace(/^то\s+/iu, '').trim();
        const normAct = normalizeRu(actionText);
        if (normAct === 'спи' || normAct === 'ложись спать') {
            actionText = 'иди спать';
        }
        const spec = matchEventCondition(condText);
        if (spec && actionText) {
            if (deps.role === 'guest') {
                return { handled: true, aclDenied: true, actions: [{ type: 'reply', text: 'Добавлять авто-правила может только хозяин или союзник.' }] };
            }
            const rule = {
                id: `${spec.key}:${Date.now()}:${st.rules.length}`,
                conditionKey: spec.key,
                conditionLabel: spec.label,
                actionText,
                sender,
                cooldownMs: 15_000,
                lastFiredAt: 0,
                wasActive: false,
            };
            st.rules.push(rule);
            return {
                handled: true,
                actions: [{
                    type: 'reply',
                    text: `Добавил правило: когда ${spec.label} — «${actionText}».`,
                }],
            };
        }
    }

    // 4. Периодические задачи "каждые <N> (мин|сек) <действие>"
    const periodicMatch = text.match(/^кажды[ех]\s+(\d{1,3})\s*(мин\p{L}*|сек\p{L}*|м|с)\s+(.+)$/iu);
    if (periodicMatch) {
        const num = Math.max(1, Number(periodicMatch[1]) || 1);
        const unitRaw = periodicMatch[2].toLowerCase();
        const isMinutes = unitRaw.startsWith('м');
        const intervalMs = Math.max(200, isMinutes ? num * 60_000 : num * 1000);
        const actionText = periodicMatch[3].trim();
        const label = `${num} ${isMinutes ? 'мин.' : 'сек.'}`;

        if (deps.role === 'guest') {
            return { handled: true, aclDenied: true, actions: [{ type: 'reply', text: 'Запускать периодические задачи может только хозяин или союзник.' }] };
        }
        if (typeof deps.schedulePeriodic === 'function') {
            deps.schedulePeriodic(intervalMs, actionText, sender, label);
        } else if (agent && typeof deps.executePeriodic === 'function') {
            const handle = setInterval(() => {
                if (isBotBusyForBackgroundAction(agent)) return;
                agent._horizonBgMutex = true;
                Promise.resolve()
                    .then(() => deps.executePeriodic(agent, sender, actionText, { fromTrigger: true }))
                    .catch(() => {})
                    .finally(() => { agent._horizonBgMutex = false; });
            }, intervalMs);
            handle.unref?.();
            st.intervals.add(handle);
            st.periodicMeta.push({ intervalMs, intervalLabel: label, actionText, sender });
        }
        return {
            handled: true,
            actions: [{
                type: 'reply',
                text: `Запустил периодическую задачу: каждые ${label} — «${actionText}».`,
            }],
        };
    }

    return null;
}

/**
 * Проверяет активные событийные правила в медленном тике (если бот не в активном бою).
 */
export async function evaluateEventTriggers(agent, executeFn, now = Date.now()) {
    const bot = agent?.bot;
    if (!bot || isBotBusyForBackgroundAction(agent)) return [];
    const st = getTriggerState(agent);
    if (!st.rules.length) return [];

    const fired = [];
    const toRemove = new Set();
    for (const rule of st.rules) {
        if (isBotBusyForBackgroundAction(agent)) break;

        if (rule.kind === 'geo_home' && rule.homePos && bot.entity?.position) {
            const dx = bot.entity.position.x - rule.homePos.x;
            const dz = bot.entity.position.z - rule.homePos.z;
            const d = Math.hypot(dx, dz);
            if (!rule.armed) {
                if (d > (rule.armDist ?? 36)) {
                    rule.armed = true;
                }
                continue;
            }
            if (d <= (rule.enterDist ?? 20)) {
                rule.armed = false;
                rule.lastFiredAt = now;
                if (rule.oneShot) toRemove.add(rule);
                getDecisionLogger(agent)?.log('trigger_fired', {
                    condition: 'geo_home',
                    action: rule.actionText,
                });
                fired.push(rule);
                if (typeof executeFn === 'function') {
                    agent._horizonBgMutex = true;
                    try {
                        await Promise.resolve(executeFn(agent, rule.sender, rule.actionText, { fromTrigger: true })).catch(() => {});
                    } finally {
                        agent._horizonBgMutex = false;
                    }
                }
            }
            continue;
        }

        const spec = CONDITION_SPECS.find(s => s.key === rule.conditionKey);
        if (!spec) continue;
        let active = false;
        try {
            active = Boolean(spec.check(bot));
        } catch {
            active = false;
        }
        const isEdgeOnly = rule.conditionKey === 'night' || rule.conditionKey === 'rain';
        if (active && (isEdgeOnly ? (!rule.wasActive && now - rule.lastFiredAt >= rule.cooldownMs) : (now - rule.lastFiredAt >= rule.cooldownMs))) {
            rule.lastFiredAt = now;
            rule.wasActive = true;
            getDecisionLogger(agent)?.log('trigger_fired', {
                condition: rule.conditionKey,
                action: rule.actionText,
            });
            fired.push(rule);
            if (typeof executeFn === 'function') {
                agent._horizonBgMutex = true;
                try {
                    await Promise.resolve(executeFn(agent, rule.sender, rule.actionText, { fromTrigger: true })).catch(() => {});
                } finally {
                    agent._horizonBgMutex = false;
                }
            }
        } else if (!active) {
            rule.wasActive = false;
        }
    }
    if (toRemove.size > 0) {
        st.rules = st.rules.filter(r => !toRemove.has(r));
    }
    return fired;
}
