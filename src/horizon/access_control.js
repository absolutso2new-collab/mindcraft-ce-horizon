// Система ролей (owner | ally | guest) и защита от конфликта приказов в LAN для Horizon:
// - Если owner ещё не назначен явно — все игроки сохраняют полные права (обратная совместимость тестов)
// - Если owner задан (settings.horizon_owner, «я хозяин» или WorldMemory.playerProfiles), ally не может:
//   1) выполнять консольные/OP команды (!serverCmd / /give / /tp)
//   2) прерывать активную задачу хозяина (stop / pause / cancel / перекрывающие конечные задачи)
//   3) вызывать «отдай всё» (__all__) или снятие брони (!unequipArmor)
// - guest полностью игнорируется (либо получает отказ при прямом обращении к боту)

import settings from '../agent/settings.js';
import { resolveOnlinePlayerName } from './server_commands.js';

export const ROLES = {
    OWNER: 'owner',
    ALLY: 'ally',
    GUEST: 'guest',
};

const ROLE_RU = {
    owner: 'хозяин',
    ally: 'союзник',
    guest: 'гость',
};

export function getWorldOwner(agent, worldMem = null) {
    const wm = worldMem || agent?._horizonWorldMemory || agent?._worldMemory || agent?.bot?._horizonWorldMemory;
    if (agent?._horizonOwner) return agent._horizonOwner;
    if (settings?.horizon_owner) return String(settings.horizon_owner).trim();
    const profiles = wm?.data?.playerProfiles || {};
    for (const [uname, prof] of Object.entries(profiles)) {
        if (prof?.role === ROLES.OWNER) return uname;
    }
    return null;
}

export function getPlayerRole(agent, username, worldMem = null) {
    if (!username) return ROLES.GUEST;
    const owner = getWorldOwner(agent, worldMem);
    if (!owner) {
        return ROLES.OWNER;
    }
    if (username.toLowerCase() === owner.toLowerCase()) {
        return ROLES.OWNER;
    }
    const wm = worldMem || agent?._horizonWorldMemory || agent?._worldMemory || agent?.bot?._horizonWorldMemory;
    const profiles = wm?.data?.playerProfiles || {};
    const lowName = username.toLowerCase();
    const profKey = Object.keys(profiles).find(k => k.toLowerCase() === lowName);
    const profRole = profKey ? profiles[profKey]?.role : null;
    if (profRole === ROLES.OWNER || profRole === ROLES.ALLY || profRole === ROLES.GUEST) {
        return profRole;
    }
    const memRoles = agent?._horizonRoles || {};
    const memKey = Object.keys(memRoles).find(k => k.toLowerCase() === lowName);
    const memRole = memKey ? memRoles[memKey] : null;
    if (memRole === ROLES.OWNER || memRole === ROLES.ALLY || memRole === ROLES.GUEST) {
        return memRole;
    }
    return ROLES.ALLY;
}

export function setPlayerRole(agent, username, role, worldMem = null) {
    if (!username || !Object.values(ROLES).includes(role)) return false;
    const wm = worldMem || agent?._horizonWorldMemory || agent?._worldMemory || agent?.bot?._horizonWorldMemory;
    if (role === ROLES.OWNER && agent) {
        agent._horizonOwner = username;
    }
    const lowUser = String(username).toLowerCase();
    if (wm?.data) {
        if (!wm.data.playerProfiles || typeof wm.data.playerProfiles !== 'object') {
            wm.data.playerProfiles = {};
        }
        const existingKey = Object.keys(wm.data.playerProfiles).find(k => k.toLowerCase() === lowUser);
        const prev = (existingKey ? wm.data.playerProfiles[existingKey] : null) || {};
        if (existingKey && existingKey !== username) {
            delete wm.data.playerProfiles[existingKey];
        }
        wm.data.playerProfiles[username] = {
            ...prev,
            role,
            updatedAt: Date.now(),
        };
        wm.scheduleSave?.();
    } else if (agent) {
        if (!agent._horizonRoles) agent._horizonRoles = {};
        const existingKey = Object.keys(agent._horizonRoles).find(k => k.toLowerCase() === lowUser);
        if (existingKey && existingKey !== username) {
            delete agent._horizonRoles[existingKey];
        }
        agent._horizonRoles[username] = role;
    }
    return true;
}

/**
 * Разбирает команды управления ролями («я хозяин», «добавь в союзники <Ник>», «запрети команды <Ник>», «кто хозяин»).
 */
export function parseAclCommand(rawText, sender, agent, bot = null) {
    const text = String(rawText || '').trim();
    if (!text) return null;
    const low = text.toLowerCase().replace(/ё/g, 'е').replace(/\s+/g, ' ').trim();
    const wm = agent?._horizonWorldMemory || agent?._worldMemory || bot?._horizonWorldMemory;
    const currentOwner = getWorldOwner(agent, wm);

    if (/^(?:я\s+(?:твой\s+)?(?:хозяин|владелец)|i\s+am\s+(?:your\s+)?owner)$/u.test(low)) {
        if (!currentOwner || currentOwner.toLowerCase() === String(sender || '').toLowerCase()) {
            setPlayerRole(agent, sender, ROLES.OWNER, wm);
            return {
                type: 'reply',
                text: `Принял! Назначил тебя хозяином (${sender}). Остальные игроки по LAN имеют роль союзника.`,
            };
        }
        return {
            type: 'reply',
            text: `У меня уже есть хозяин: ${currentOwner}. Сменить права может только он.`,
        };
    }

    if (/^(?:кто\s+(?:хозяин|владелец)|моя\s+роль|какие\s+роли|список\s+ролей)$/u.test(low)) {
        const myRole = getPlayerRole(agent, sender, wm);
        const ownerNote = currentOwner ? `Хозяин: ${currentOwner}.` : 'Хозяин явно не назначен (свободный режим LAN).';
        return {
            type: 'reply',
            text: `${ownerNote} Твоя роль (${sender}): ${ROLE_RU[myRole] || myRole}.`,
        };
    }

    const allyMatch = text.match(/^(?:назнач\p{L}*\s+союзником|добав\p{L}*\s+в\s+союзники|сделай\s+(?:другом|союзником)|разреши\s+команды(?:\s+для)?)\s+([A-Za-z0-9_]{2,20})$/iu);
    if (allyMatch) {
        if (currentOwner && String(sender || '').toLowerCase() !== currentOwner.toLowerCase()) {
            return { type: 'reply', text: `Назначать союзников может только хозяин (${currentOwner}).` };
        }
        if (!currentOwner && sender) setPlayerRole(agent, sender, ROLES.OWNER, wm);
        const target = resolveOnlinePlayerName(allyMatch[1], bot) || allyMatch[1];
        setPlayerRole(agent, target, ROLES.ALLY, wm);
        return { type: 'reply', text: `Игрок ${target} назначен союзником.` };
    }

    const guestMatch = text.match(/^(?:назнач\p{L}*\s+гостем|перевед\p{L}*\s+в\s+гости|запрети\s+команды(?:\s+для)?|игнорируй)\s+([A-Za-z0-9_]{2,20})$/iu);
    if (guestMatch) {
        if (currentOwner && String(sender || '').toLowerCase() !== currentOwner.toLowerCase()) {
            return { type: 'reply', text: `Ограничивать права может только хозяин (${currentOwner}).` };
        }
        if (!currentOwner && sender) setPlayerRole(agent, sender, ROLES.OWNER, wm);
        const target = resolveOnlinePlayerName(guestMatch[1], bot) || guestMatch[1];
        setPlayerRole(agent, target, ROLES.GUEST, wm);
        return { type: 'reply', text: `Игрок ${target} переведён в гости — его команды управления игнорируются.` };
    }

    return null;
}

const INTERRUPT_ACTION_TYPES = new Set(['stopAll', 'pauseTask', 'resumeTask', 'cancelFinite']);
const READONLY_TYPES = new Set([
    'reply', 'suggest', 'summary', 'lookAround', 'inventoryCountQuery',
    'savedPlaces', 'worldChestQuery', 'taskStatus', 'debugStatus', 'playerDeathCoords',
]);

/**
 * Проверяет права sender на выполнение пакета actions при текущем состоянии задач.
 */
export function checkActionPermissions(agent, sender, actions = [], taskState = null, addressed = false) {
    const owner = getWorldOwner(agent);
    if (!owner) return { allowed: true, role: ROLES.OWNER };

    const role = getPlayerRole(agent, sender);
    if (role === ROLES.OWNER) return { allowed: true, role };

    if (role === ROLES.GUEST) {
        return {
            allowed: false,
            role,
            reason: 'guest_ignored',
            silent: !addressed,
            reply: addressed ? `У тебя нет прав управлять ботом (роль: гость). Хозяин: ${owner}.` : null,
        };
    }

    // Роль ALLY
    const ownerHasActiveFinite = Boolean(
        taskState?.activeFiniteTask &&
        (!taskState.activeFiniteTask.sender || taskState.activeFiniteTask.sender.toLowerCase() === owner.toLowerCase())
    );
    const ownerHasStanding = Boolean(
        taskState?.standingTask &&
        (!taskState.standingTask.sender || taskState.standingTask.sender.toLowerCase() === owner.toLowerCase())
    );

    for (const action of actions) {
        if (!action) continue;
        if (READONLY_TYPES.has(action.type)) continue;

        const cmd = String(action.cmd || '');
        if (action.type === 'serverCmd' || action.type === 'locateAndTp' || /^\s*!serverCmd\b/i.test(cmd)) {
            return {
                allowed: false,
                role,
                reason: 'ally_denied_op',
                reply: `Консольные/OP-команды доступны только хозяину (${owner}).`,
            };
        }
        if (action.type === 'opDialog' && action.dialog?.kind !== 'shelter_material') {
            return {
                allowed: false,
                role,
                reason: 'ally_denied_op',
                reply: `Выдача через консоль доступна только хозяину (${owner}).`,
            };
        }
        if (cmd.includes('!unequipArmor') || /!giveSafe\([^,]+,\s*"__all__"/i.test(cmd)) {
            return {
                allowed: false,
                role,
                reason: 'ally_denied_gear',
                reply: `Снимать броню и отдавать весь инвентарь разрешено только хозяину (${owner}).`,
            };
        }
        if ((INTERRUPT_ACTION_TYPES.has(action.type) || action.type === 'standing') && (ownerHasActiveFinite || ownerHasStanding)) {
            return {
                allowed: false,
                role,
                reason: 'ally_cannot_interrupt_owner',
                reply: `Сейчас выполняю задачу хозяина (${owner}), подожди завершения.`,
            };
        }
        if (ownerHasActiveFinite && !READONLY_TYPES.has(action.type)) {
            return {
                allowed: false,
                role,
                reason: 'ally_cannot_interrupt_owner',
                reply: `Сейчас выполняю задачу хозяина (${owner}), подожди завершения.`,
            };
        }
    }

    return { allowed: true, role };
}
