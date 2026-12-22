import fs from 'node:fs';
import http from 'node:http';
import tls from 'node:tls';
import path from 'node:path';
import { learnFromPlayerMessage } from './dialogue_brain.js';
import { formatOwnerActivitySummary } from './companion_ai.js';
import { ruLabel } from './mc_ru_dict.js';

let cachedKeysFile = null;
let cachedKeysMtime = 0;

function loadKeysSafe() {
    try {
        const keyPath = path.resolve(process.cwd(), 'keys.json');
        const st = fs.statSync(keyPath);
        if (!cachedKeysFile || st.mtimeMs !== cachedKeysMtime) {
            cachedKeysFile = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
            cachedKeysMtime = st.mtimeMs;
        }
        return cachedKeysFile || {};
    } catch {
        return {};
    }
}

export function getGroqConfig() {
    const fileKeys = loadKeysSafe();
    const apiKey = String(
        process.env.GROQCLOUD_API_KEY ||
        process.env.GROQ_API_KEY ||
        fileKeys.GROQCLOUD_API_KEY ||
        fileKeys.GROQ_API_KEY ||
        ''
    ).trim();
    const proxyUrl = String(
        process.env.HORIZON_GROQ_PROXY ||
        process.env.HTTPS_PROXY ||
        process.env.HTTP_PROXY ||
        fileKeys.HORIZON_GROQ_PROXY ||
        ''
    ).trim();
    const model = String(
        process.env.HORIZON_GROQ_MODEL ||
        fileKeys.HORIZON_GROQ_MODEL ||
        'openai/gpt-oss-120b'
    ).trim() || 'openai/gpt-oss-120b';
    const geminiKey = String(
        process.env.GEMINI_API_KEY ||
        fileKeys.GEMINI_API_KEY ||
        ''
    ).trim();
    const geminiModel = String(
        process.env.HORIZON_GEMINI_MODEL ||
        fileKeys.HORIZON_GEMINI_MODEL ||
        'gemini-3.5-flash-lite'
    ).trim() || 'gemini-3.5-flash-lite';
    const geminiProxyUrl = String(
        process.env.HORIZON_GEMINI_PROXY ||
        fileKeys.HORIZON_GEMINI_PROXY ||
        proxyUrl ||
        ''
    ).trim();
    return { apiKey, proxyUrl, model, geminiKey, geminiModel, geminiProxyUrl };
}

export function hasGroqConfigured() {
    const { apiKey, geminiKey } = getGroqConfig();
    return Boolean(apiKey || geminiKey);
}

function postJsonViaHttpProxy(targetUrl, proxyUrl, headers, payloadStr, timeoutMs = 7000) {
    return new Promise((resolve, reject) => {
        const u = new URL(targetUrl);
        const p = new URL(proxyUrl);
        const targetPort = Number(u.port) || 443;
        const proxyPort = Number(p.port) || 8000;
        const connectHeaders = {
            Host: `${u.hostname}:${targetPort}`,
        };
        if (p.username || p.password) {
            const auth = Buffer.from(`${decodeURIComponent(p.username)}:${decodeURIComponent(p.password)}`).toString('base64');
            connectHeaders['Proxy-Authorization'] = `Basic ${auth}`;
        }

        let settled = false;
        const done = (err, val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (err) reject(err);
            else resolve(val);
        };

        const req = http.request({
            host: p.hostname,
            port: proxyPort,
            method: 'CONNECT',
            path: `${u.hostname}:${targetPort}`,
            headers: connectHeaders,
        });

        let rawSocket = null;
        let activeTlsSocket = null;
        const doneWithCleanup = (err, val) => {
            if (err) {
                try { activeTlsSocket?.destroy(); } catch { /* ignore */ }
                try { rawSocket?.destroy(); } catch { /* ignore */ }
            }
            done(err, val);
        };
        const timer = setTimeout(() => {
            try { req.destroy(); } catch { /* ignore */ }
            try { activeTlsSocket?.destroy(); } catch { /* ignore */ }
            try { rawSocket?.destroy(); } catch { /* ignore */ }
            doneWithCleanup(new Error(`Groq proxy timeout after ${timeoutMs}ms`));
        }, timeoutMs);

        req.on('error', (err) => doneWithCleanup(err));
        req.on('connect', (res, socket) => {
            rawSocket = socket;
            socket.on('error', (err) => doneWithCleanup(err));
            if (res.statusCode !== 200) {
                try { socket.destroy(); } catch { /* ignore */ }
                return doneWithCleanup(new Error(`Proxy CONNECT failed: HTTP ${res.statusCode}`));
            }
            const tlsSocket = tls.connect({
                socket,
                servername: u.hostname,
            }, () => {
                const bodyBuf = Buffer.from(payloadStr, 'utf8');
                const headerLines = [
                    `POST ${u.pathname}${u.search} HTTP/1.1`,
                    `Host: ${u.hostname}`,
                    `Content-Type: application/json`,
                    `Content-Length: ${bodyBuf.length}`,
                    `Connection: close`,
                ];
                for (const [k, v] of Object.entries(headers || {})) {
                    headerLines.push(`${k}: ${v}`);
                }
                tlsSocket.write(`${headerLines.join('\r\n')}\r\n\r\n`);
                tlsSocket.write(bodyBuf);
            });

            activeTlsSocket = tlsSocket;
            const chunks = [];
            tlsSocket.on('data', (c) => chunks.push(c));
            tlsSocket.on('error', (err) => doneWithCleanup(err));
            tlsSocket.on('close', () => {
                if (!settled) doneWithCleanup(new Error('TLS socket closed prematurely'));
            });
            tlsSocket.on('end', () => {
                try {
                    const rawBuf = Buffer.concat(chunks);
                    const sepIdx = rawBuf.indexOf('\r\n\r\n');
                    if (sepIdx === -1) return doneWithCleanup(new Error('Invalid HTTP response from Groq'));
                    const head = rawBuf.subarray(0, sepIdx).toString('utf8');
                    let bodyBuf = rawBuf.subarray(sepIdx + 4);
                    const statusMatch = head.match(/^HTTP\/\d\.\d\s+(\d+)/);
                    const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
                    if (/transfer-encoding:\s*chunked/i.test(head)) {
                        bodyBuf = decodeChunkedBuffer(bodyBuf);
                    }
                    const body = bodyBuf.toString('utf8');
                    if (statusCode < 200 || statusCode >= 300) {
                        return doneWithCleanup(new Error(`Groq HTTP ${statusCode}: ${body.slice(0, 240)}`));
                    }
                    doneWithCleanup(null, JSON.parse(body));
                } catch (err) {
                    doneWithCleanup(err);
                }
            });
        });

        req.end();
    });
}

function decodeChunkedBuffer(rawBuf) {
    const out = [];
    let pos = 0;
    let sawZeroChunk = false;
    while (pos < rawBuf.length) {
        const lineEnd = rawBuf.indexOf('\r\n', pos);
        if (lineEnd === -1) break;
        const sizeHex = rawBuf.subarray(pos, lineEnd).toString('ascii').split(';')[0].trim();
        const size = parseInt(sizeHex, 16);
        if (!Number.isFinite(size) || size < 0) break;
        if (size === 0) {
            sawZeroChunk = true;
            break;
        }
        const start = lineEnd + 2;
        if (start + size > rawBuf.length) break;
        out.push(rawBuf.subarray(start, start + size));
        pos = start + size + 2;
    }
    if (out.length > 0) return Buffer.concat(out);
    return sawZeroChunk ? Buffer.alloc(0) : rawBuf;
}

async function callGroqApi(messages, cfg, fetchImpl = null) {
    const bodyObj = {
        model: cfg.model,
        messages,
        max_completion_tokens: 380,
        temperature: 0.6,
        reasoning_effort: 'low',
    };
    const payloadStr = JSON.stringify(bodyObj);
    const headers = {
        Authorization: `Bearer ${cfg.apiKey}`,
    };

    if (typeof fetchImpl === 'function') {
        return fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: payloadStr,
        });
    }

    if (cfg.proxyUrl) {
        return postJsonViaHttpProxy('https://api.groq.com/openai/v1/chat/completions', cfg.proxyUrl, headers, payloadStr, 7000);
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
        const resp = await fetch('https://api.groq.com/openai/v1/chat/completions', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: payloadStr,
            signal: ctrl.signal,
        });
        if (!resp.ok) {
            const errTxt = await resp.text().catch(() => '');
            throw new Error(`Groq HTTP ${resp.status}: ${errTxt.slice(0, 200)}`);
        }
        return await resp.json();
    } finally {
        clearTimeout(timer);
    }
}

export function recordCompanionChatTurn(agent, role, content) {
    if (!agent || !content) return;
    if (!Array.isArray(agent._groqChatHistory)) {
        agent._groqChatHistory = [];
    }
    const clean = String(content).replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const maxLen = role === 'user' ? 100 : 140;
    agent._groqChatHistory.push({ role: role === 'assistant' ? 'assistant' : 'user', content: clean.slice(0, maxLen) });
    if (agent._groqChatHistory.length > 6) {
        agent._groqChatHistory.splice(0, agent._groqChatHistory.length - 6);
    }
}

export function getWorldSleepLightState(bot) {
    const dimRaw = String(bot?.game?.dimension || 'overworld').toLowerCase();
    const isOverworld = !dimRaw.includes('end') && !dimRaw.includes('nether');
    const tod = ((Number(bot?.time?.timeOfDay ?? 0) % 24000) + 24000) % 24000;
    const isNight = tod >= 12541 && tod <= 23458;
    const isDusk = tod >= 11200 && tod < 12541;
    const isThunder = Boolean((bot?.thunderState ?? 0) > 0);
    const isRaining = Boolean(bot?.isRaining) || isThunder;
    const canSleepNow = isOverworld && (isNight || isThunder);
    const inv = bot?.inventory?.items?.() || [];
    const hasBedInInv = inv.some(i => String(i?.name || '').endsWith('_bed'));
    const hasTorchesInInv = inv.some(i => i?.name === 'torch' || i?.name === 'soul_torch');
    let hasBedNearby = false;
    try {
        if (typeof bot?.findBlocks === 'function') {
            hasBedNearby = bot.findBlocks({
                matching: (b) => Boolean(b?.name && b.name.endsWith('_bed')),
                maxDistance: 16,
                count: 1,
            }).length > 0;
        }
    } catch {
        // ignore
    }
    const dayPhase = isNight ? 'ночь' : (isDusk ? 'закат (скоро ночь)' : 'день');
    const weather = isThunder ? 'гроза' : (isRaining ? 'дождь' : 'ясно');
    return {
        dim: dimRaw,
        isOverworld,
        tod,
        isNight,
        isDusk,
        isThunder,
        isRaining,
        canSleepNow,
        hasBedInInv,
        hasBedNearby,
        hasTorchesInInv,
        dayPhase,
        weather,
    };
}

/**
 * Извлекает из реплики бота (ИИ или проактивного компаньона) конкретное предложение действия,
 * чтобы на ответ игрока («да», «ставь», «строй», «го») скрипт ГАРАНТИРОВАННО выполнил реальную команду.
 */
export function extractOfferFromCompanionText(text, bot = null, sender = 'Player') {
    const low = String(text || '').toLowerCase();
    if (!low) return null;
    const isQuestionOrOffer = /\?|\b(?:может|хочешь|давай|могу|пойд[её]м|если\s+хочешь|если\s+надо|сказат|скажи)\b/u.test(low);
    if (!isQuestionOrOffer) return null;

    const safeSender = String(sender || 'Player').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const st = getWorldSleepLightState(bot);

    const mentionsSleep = /(?:поспат|спат[ьи]|кроват|леч[ь]|ложит)/u.test(low);
    const mentionsTorches = /(?:факел|освет)/u.test(low);
    const mentionsShelter = /(?:укрыти|домик|постро\p{L}*\s+(?:дом|шалаш|укрыт|баз)|пережд\p{L}*\s+в\s+укрыт)/u.test(low);
    const mentionsWood = /(?:дерев\p{L}*\s+наруб|наруб\p{L}*\s+дерев|добы\p{L}*\s+дерев)/u.test(low);
    const mentionsMobs = /(?:моб\p{L}*\s+погон|погон\p{L}*\s+моб|уби\p{L}*\s+моб|зачист\p{L}*\s+моб)/u.test(low);
    const mentionsBoat = /(?:в\s+лодк|поплы\p{L}*|на\s+лодк)/u.test(low);

    if (mentionsSleep && mentionsTorches) {
        if (!st.canSleepNow) {
            return { kind: 'light_up', cmd: '!lightUpArea(16)', label: 'осветить факелами', expiresAt: Date.now() + 90_000 };
        }
        return {
            kind: 'sleep_or_light',
            cmd: `!sleepWithOwner("${safeSender}")`,
            altCmd: '!lightUpArea(16)',
            label: 'поставить кровать и поспать (или осветить факелами)',
            expiresAt: Date.now() + 90_000,
        };
    }
    if (mentionsSleep) {
        if (!st.canSleepNow) return null; // Днём в ясную погоду или в Энде/Аду не сохраняем невыполнимый сон
        return {
            kind: 'sleep',
            cmd: `!sleepWithOwner("${safeSender}")`,
            label: 'поставить кровать и поспать',
            expiresAt: Date.now() + 90_000,
        };
    }
    if (mentionsTorches) {
        return { kind: 'light_up', cmd: '!lightUpArea(16)', label: 'осветить всё факелами', expiresAt: Date.now() + 90_000 };
    }
    if (mentionsShelter) {
        return { kind: 'shelter', cmd: '!buildShelter(5, true, "")', label: 'построить укрытие', expiresAt: Date.now() + 90_000 };
    }
    if (mentionsWood) {
        return { kind: 'collect_log', cmd: '!collectSmart("log", 16)', label: 'нарубить дерева', expiresAt: Date.now() + 90_000 };
    }
    if (mentionsMobs) {
        return { kind: 'fight_mobs', cmd: '!fightMobSmart("hostile", 5, 32)', label: 'погонять мобов', expiresAt: Date.now() + 90_000 };
    }
    if (mentionsBoat) {
        return { kind: 'mount_boat', cmd: `!mountBoat("${safeSender}", false)`, label: 'сесть в лодку', expiresAt: Date.now() + 90_000 };
    }
    return null;
}

export function buildCompanionContext(agent, sender = 'Player') {
    const bot = agent?.bot;
    if (!bot) return 'Бот: HorizonBot (вне мира)';
    const hp = Math.round(Number(bot.health ?? 20));
    const food = Math.round(Number(bot.food ?? 20));
    const pos = bot.entity?.position
        ? `[${Math.round(bot.entity.position.x)}, ${Math.round(bot.entity.position.y)}, ${Math.round(bot.entity.position.z)}]`
        : '[?]';
    const st = getWorldSleepLightState(bot);

    const inv = (bot.inventory?.items?.() || [])
        .slice(0, 8)
        .map(i => `${ruLabel(i.name)} x${i.count}`)
        .join(', ') || 'пусто';

    const nearMobs = [];
    if (bot.entity?.position && bot.entities) {
        for (const e of Object.values(bot.entities)) {
            if (!e || e.id === bot.entity.id || !e.position) continue;
            if (e.type === 'player' || e.type === 'object') continue;
            const d = bot.entity.position.distanceTo(e.position);
            if (d <= 18) {
                nearMobs.push(`${ruLabel(e.name || 'mob')}(${Math.round(d)}м)`);
            }
            if (nearMobs.length >= 4) break;
        }
    }

    const taskInfo = agent?._horizonTaskState?.activeFiniteLabel
        || agent?._horizonTaskState?.standingTask?.label
        || 'свободен';
    const lastRes = agent?._horizonLastSkillResult;
    const lastErrInfo = (lastRes && lastRes.ok === false)
        ? `${lastRes.code || 'FAILED'}: ${lastRes.messageRu || lastRes.message || 'ошибка'}`
        : 'нет';

    const sanitizeCtx = (s) => String(s || '').replace(/[\r\n]+/g, ' ').replace(/\bCMD\s*:/gi, '').replace(/![a-zA-Z_]+\s*\(/g, '').trim();
    const brain = agent?._horizonGlobalBrain || bot?._horizonGlobalBrain || null;
    const playerMem = sanitizeCtx(brain?.getPlayerProfileSummary?.(sender, 130) || '');
    const ownerAct = sanitizeCtx(formatOwnerActivitySummary(bot));
    const recentLogs = (agent?._horizonDecisionLogger?.getRecent?.(3) || [])
        .map(e => e?.type || '')
        .filter(Boolean)
        .join(', ');
    const sleepAvail = st.canSleepNow
        ? `можно (${st.isThunder ? 'гроза' : 'ночь'})`
        : (st.isOverworld ? 'НЕЛЬЗЯ (сейчас день, ясно)' : 'НЕЛЬЗЯ (кровать взорвётся в этом мире)');
    const bedState = st.hasBedNearby ? 'есть рядом' : (st.hasBedInInv ? 'в инвентаре' : (bot._horizonHasOp !== false ? 'нет (могу поставить)' : 'нет'));
    const ctxLines = [
        `Бот: ${bot.username || 'HorizonBot'}, собеседник: ${sender}`,
        `HP: ${hp}/20, Еда: ${food}/20, Позиция: ${pos}, Мир: ${st.dim}, Время: ${st.dayPhase}, Погода: ${st.weather}`,
        `Сон сейчас: ${sleepAvail}; Кровать: ${bedState}; Факелы: ${st.hasTorchesInInv ? 'есть' : 'нет'}`,
        `Задача: ${taskInfo}`,
        `Последняя ошибка скрипта: ${lastErrInfo}`,
        `Рядом мобы(<=18м): ${nearMobs.length ? nearMobs.join(', ') : 'никого'}`,
        `Инвентарь: ${inv}`,
    ];
    if (playerMem) ctxLines.push(`О ${sender}: ${playerMem}`);
    if (ownerAct) ctxLines.push(`Последние действия ${sender}: ${ownerAct}`);
    if (recentLogs) ctxLines.push(`Логи бота: ${recentLogs}`);
    return ctxLines.join('\n');
}

const ALLOWED_GROQ_CMD_RE = /^!(?:followPlayer|guardPlayer|fightMobSmart|buildShelter|flattenArea|collectSmart|clearBlocksNearby|lightUpArea|mountBoat|dismountBoat|sailBoat|serverCmd|stop|goToPlayer|sleepWithOwner|pickupItems|dropTrash)\b/;
const BLOCKED_GROQ_SLASH_RE = /^\/(?:op|deop|ban|ban-ip|pardon|pardon-ip|kick|stop|restart|reload|save-off|whitelist|gamerule|gamemode|execute|function|data|fill|setblock|clone|kill|clear|summon|tp|teleport|give|effect|spreadplayers)\b/i;

export function validateGroqCommand(cmd) {
    const clean = String(cmd || '').trim();
    if (!clean || clean === 'null') return null;
    if (!ALLOWED_GROQ_CMD_RE.test(clean)) return null;
    if (/[\r\n]/.test(clean) || clean.length > 220) return null;
    if (clean.startsWith('!serverCmd(')) {
        const m = clean.match(/^!serverCmd\(\s*"([^"]*)"\s*\)$/);
        if (!m) return null;
        const rawSlash = m[1].trim();
        const normSlash = rawSlash.replace(/^\/?[a-z0-9_.-]+:/i, '/').replace(/^(?!\/)/, '/');
        if (BLOCKED_GROQ_SLASH_RE.test(normSlash)) return null;
    }
    return clean;
}

export async function askGroqCompanion(rawMessage, { agent = null, sender = 'Player', fetchImpl = null } = {}) {
    const cfg = getGroqConfig();
    if (!cfg.apiKey && !cfg.geminiKey && typeof fetchImpl !== 'function') return null;

    learnFromPlayerMessage(rawMessage, { agent, bot: agent?.bot || null, sender });
    const ctxText = buildCompanionContext(agent, sender);
    const botName = agent?.bot?.username || 'HorizonBot';

    if (agent && !Array.isArray(agent._groqChatHistory)) {
        agent._groqChatHistory = [];
    }
    const history = agent?._groqChatHistory || [];

    const systemPrompt = [
        `Ты ${botName}, адекватный живой друг-напарник ${sender} в Minecraft. Отвечай по-русски (без английских названий предметов), коротко и связно (1-2 предложения), строго по смыслу последнего сообщения и истории диалога. Не меняй тему резко и не навязывай действия, если игрок отказался («не хочу», «нет»).`,
        `СТРОГИЕ ПРАВИЛА ПРАВДИВОСТИ:`,
        `1) НИКОГДА не предлагай спать/ставить кровать, если в контексте «Сон сейчас: НЕЛЬЗЯ» (днём в ясную погоду или в Незере/Энде). Предлагай кровать/факелы ТОЛЬКО ночью, на закате или в грозу.`,
        `2) Предлагай ТОЛЬКО то, что есть в списке команд ниже. НИКОГДА не пиши «ставлю / уже сплю / строю / делаю / освещаю» без строки CMD: !команда — иначе ты врёшь!`,
        `3) Если игрок явно просит или соглашается на действие («да», «ставь», «строй», «освещай», «погнали»), в конце с новой строки ОБЯЗАТЕЛЬНО пиши строго без угловых скобок: CMD: !команда. Если только спрашиваешь вопросом («хочешь...?»), CMD не пиши.`,
        `Команды: !followPlayer("${sender}",3) | !guardPlayer("${sender}",3,18) | !fightMobSmart("hostile",5,32) | !buildShelter(5,true,"") | !flattenArea(12,12,true) | !lightUpArea(16) | !clearBlocksNearby("torch,wall_torch",16) | !sleepWithOwner("${sender}") | !mountBoat("${sender}",false) | !sailBoat("island","","${sender}",0) | !collectSmart("<id>",N) | !stop`,
        ctxText,
    ].join('\n');

    // Локальное автосжатие контекста: держим до 6 последних реплик в бюджете <= ~1850 символов
    let trimmedHistory = history.slice(-6).map(m => ({
        role: m.role,
        content: String(m.content || '').slice(0, m.role === 'user' ? 100 : 130),
    }));
    const estChars = () => systemPrompt.length + trimmedHistory.reduce((s, m) => s + m.content.length, 0) + String(rawMessage).length;
    if (estChars() > 1850 && trimmedHistory.length > 4) {
        trimmedHistory = trimmedHistory.slice(-4);
    }
    if (estChars() > 1950 && trimmedHistory.length > 2) {
        trimmedHistory = trimmedHistory.slice(-2);
    }
    if (estChars() > 2100) {
        trimmedHistory = [];
    }

    const messages = [
        { role: 'system', content: systemPrompt },
        ...trimmedHistory,
        { role: 'user', content: String(rawMessage).slice(0, 260) },
    ];

    let content = '';
    let providerTag = 'HorizonGroq';

    if (cfg.apiKey || typeof fetchImpl === 'function') {
        try {
            const data = await callGroqApi(messages, cfg, fetchImpl);
            content = String(data?.choices?.[0]?.message?.content || '').trim();
        } catch (err) {
            console.warn('[HorizonGroq] request failed:', err?.message || err);
        }
    }

    if (!content && (cfg.geminiKey || typeof fetchImpl === 'function')) {
        try {
            providerTag = 'HorizonGemini';
            const geminiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${cfg.geminiModel}:generateContent?key=${encodeURIComponent(cfg.geminiKey || '')}`;
            const contents = [
                ...history.slice(-4).map(m => ({
                    role: m.role === 'assistant' ? 'model' : 'user',
                    parts: [{ text: String(m.content || '') }],
                })),
                { role: 'user', parts: [{ text: String(rawMessage).slice(0, 400) }] },
            ];
            const payloadStr = JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents,
                generationConfig: {
                    maxOutputTokens: 220,
                    temperature: 0.6,
                },
            });
            let data;
            if (typeof fetchImpl === 'function') {
                data = await fetchImpl(geminiUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: payloadStr,
                });
            } else if (cfg.geminiProxyUrl) {
                data = await postJsonViaHttpProxy(geminiUrl, cfg.geminiProxyUrl, {}, payloadStr, 7000);
            } else {
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 7000);
                try {
                    const resp = await fetch(geminiUrl, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: payloadStr,
                        signal: ctrl.signal,
                    });
                    if (!resp.ok) throw new Error(`Gemini HTTP ${resp.status}`);
                    data = await resp.json();
                } finally {
                    clearTimeout(timer);
                }
            }
            content = String(data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
        } catch (err) {
            console.warn('[HorizonGemini] request failed:', err?.message || err);
        }
    }

    if (!content) return null;
    content = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim();

    let parsed = null;
    try {
        parsed = JSON.parse(content);
    } catch {
        const m = content.match(/\{[\s\S]*\}/);
        if (m) {
            try { parsed = JSON.parse(m[0]); } catch { /* ignore */ }
        }
    }
    let reply = '';
    let cmd = null;
    if (parsed && typeof parsed === 'object' && ('reply' in parsed || 'cmd' in parsed)) {
        reply = String(parsed.reply || '').trim();
        cmd = validateGroqCommand(parsed.cmd);
    } else {
        const cmdMatch = content.match(/(?:^|[\r\n.\s])CMD\s*:\s*<?\s*`?(![^\r\n>`]+)`?\s*>?/i);
        if (cmdMatch) {
            cmd = validateGroqCommand(cmdMatch[1].trim());
            reply = content.replace(cmdMatch[0], ' ').trim();
        } else {
            reply = content;
        }
    }
    // Никогда не выпускаем сырой CMD: или !команду(...) в игровой чат!
    reply = reply
        .replace(/\bCMD\s*:\s*<?\s*`?![^\r\n>`]*`?\s*>?/gi, '')
        .replace(/![a-zA-Z_][a-zA-Z0-9_]*\s*(?:\([^)]*\))?/g, '')
        .replace(/\s*[—–]\s*/g, ', ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 240);
    // Защита от самовольного запуска команд (напр. !buildShelter) когда ИИ сам задаёт вопрос-предложение («хочешь построить шалаш?»)
    if (cmd && /(?:хочешь|может|давай|нужно\s+ли|построить\s+тебе|сделать\s+тебе)[^.!]*\?/iu.test(reply)) {
        cmd = null;
    }
    // Защита от вранья ИИ: если ИИ написал «уже сплю / ставлю кровать / освещаю / строю» без CMD — привязываем реальный скилл или поправляем!
    if (!cmd && reply && !/\?/.test(reply)) {
        const stNow = getWorldSleepLightState(agent?.bot);
        const safeSender = String(sender || 'Player').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        if (/(?:ставлю\s+кроват|уже\s+сплю|ложусь\s+спат|устраиваем\s+сон)/iu.test(reply)) {
            if (stNow.canSleepNow) {
                cmd = `!sleepWithOwner("${safeSender}")`;
            } else {
                reply = stNow.isOverworld
                    ? 'сейчас день и ясно, лечь спать пока нельзя — подождём ночи или грозы)'
                    : 'в этом измерении кровать взорвётся, спать можно только в обычном мире!';
            }
        } else if (/(?:ставлю\s+факел|расставляю\s+факел|освещаю)/iu.test(reply)) {
            cmd = '!lightUpArea(16)';
        } else if (/(?:начинаю\s+строит|строю\s+(?:дом|укрыт|шалаш))/iu.test(reply)) {
            cmd = '!buildShelter(5, true, "")';
        }
    }
    // Фильтр неадекватного дневного предложения сна от ИИ
    if (!cmd && reply && /(?:хочешь\s+поспат|поставить\s+кроват\p{L}*\s+и\s+поспат|пойд[её]м\s+спат)/iu.test(reply)) {
        const stNow = getWorldSleepLightState(agent?.bot);
        if (!stNow.canSleepNow && stNow.isOverworld) {
            reply = 'сейчас ясный день, спать пока рано — могу дерева нарубить, пойти в шахту или просто рядом побегать)';
        }
    }
    const isEcho = reply && reply.toLowerCase() === String(rawMessage || '').trim().toLowerCase();
    if ((!reply && !cmd) || (isEcho && !cmd)) return null;

    if (agent) {
        if (!isEcho && (reply.length >= 4 || cmd)) {
            recordCompanionChatTurn(agent, 'user', rawMessage);
            recordCompanionChatTurn(agent, 'assistant', reply || cmd);
        }
    }
    console.log(`[${providerTag}] -> reply="${reply}" cmd=${cmd || 'null'}`);
    return { reply: isEcho ? '' : reply, cmd, provider: providerTag };
}
