// Торговля с жителями (с фильтром tradeDisabled / nitwit / baby) и бартер с пиглинами (игнор piglin_brute и gold_ingot в pickupItems).

import { SKILL_CODES, makeSkillResult, withTimeout } from '../skill_result.js';
import { ruLabel, matchesFamily } from '../mc_ru_dict.js';
import { walkToNear, pickupItems } from '../horizon_skills.js';
import { ensureGoldArmorForPiglins } from './coop_skills.js';

function isVillagerBaby(ent) {
    if (!ent) return false;
    if (ent.isBaby === true) return true;
    if (ent.metadata?.[16] === true) return true;
    return false;
}

function isVillagerNitwit(ent) {
    if (!ent) return false;
    if (ent.isNitwit === true) return true;
    const prof = ent.villagerData?.profession ?? ent.profession ?? ent.metadata?.[18]?.villagerProfession;
    if (prof === 'nitwit' || prof === 'minecraft:nitwit' || prof === 11) return true;
    return false;
}

function isTradeAvailable(trade) {
    if (!trade) return false;
    if (trade.tradeDisabled) return false;
    const uses = Number(trade.nbTradeUses ?? 0);
    const maxUses = trade.maximumNbTradeUses != null ? Number(trade.maximumNbTradeUses) : Infinity;
    return uses < maxUses;
}

/**
 * Торговля с жителями: inspect | emeralds | buy.
 * withTimeout(openVillager, 3500), пропуск детёнышей и nitwit, строгий фильтр !tradeDisabled && uses < maxUses.
 */
export async function tradeWithVillagerSmart(bot, mode = 'inspect', targetItem = null, maxTrades = 8) {
    const skipSet = new Set();
    const villagers = Object.values(bot.entities || {})
        .filter(e => e && e !== bot.entity && e.position && e.name === 'villager')
        .map(e => ({ ent: e, d: bot.entity.position.distanceTo(e.position) }))
        .filter(x => x.d <= 24)
        .sort((a, b) => a.d - b.d);

    const eligible = [];
    let skippedNitwitOrBaby = 0;
    for (const v of villagers) {
        if (isVillagerBaby(v.ent) || isVillagerNitwit(v.ent)) {
            skipSet.add(v.ent.id);
            skippedNitwitOrBaby++;
            continue;
        }
        eligible.push(v.ent);
    }

    if (eligible.length === 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            skippedNitwitOrBaby,
            message: skippedNitwitOrBaby > 0
                ? 'Рядом только безработные жители (nitwit) или детёныши — торговать не с кем.'
                : 'Рядом нет жителей для торговли (в радиусе 24 бл.).',
        });
    }

    const offerSummary = [];
    let tradesDone = 0;

    for (const villager of eligible) {
        if (bot.interrupt_code) break;
        if (mode !== 'inspect' && tradesDone >= maxTrades) break;

        if (bot.entity.position.distanceTo(villager.position) > 3.2) {
            await walkToNear(bot, villager.position, 2.2, 6000);
        }

        const win = await withTimeout(
            Promise.resolve(bot.openVillager?.(villager)),
            3500,
            () => null
        );
        if (!win) {
            skipSet.add(villager.id);
            continue;
        }

        try {
            const trades = Array.isArray(win.trades) ? win.trades : [];
            for (let idx = 0; idx < trades.length; idx++) {
                const tr = trades[idx];
                if (!isTradeAvailable(tr)) continue;
                const in1 = tr.inputItem1;
                const out = tr.outputItem;
                if (!in1 || !out) continue;

                offerSummary.push(`${in1.count} ${ruLabel(in1.name)} -> ${out.count} ${ruLabel(out.name)}`);

                if (mode === 'inspect') continue;
                if (tradesDone >= maxTrades || bot.interrupt_code) break;

                const wantEmerald = mode === 'emeralds' && out.name === 'emerald';
                const wantBuy = mode === 'buy' && targetItem &&
                    (out.name === targetItem || matchesFamily(targetItem, out.name));

                if (!wantEmerald && !wantBuy) continue;

                // Проверяем наличие входных ресурсов (in1 + опционально in2) у бота
                const curInv = bot.inventory?.items?.() || [];
                const haveIn1 = curInv
                    .filter(i => i.name === in1.name)
                    .reduce((s, i) => s + (i.count || 1), 0);
                if (haveIn1 < (in1.count || 1)) continue;

                let limitByIn2 = Infinity;
                if (tr.hasItem2 && tr.inputItem2?.name) {
                    const haveIn2 = curInv
                        .filter(i => i.name === tr.inputItem2.name)
                        .reduce((s, i) => s + (i.count || 1), 0);
                    const req2 = tr.inputItem2.count || 1;
                    if (haveIn2 < req2) continue;
                    limitByIn2 = Math.floor(haveIn2 / req2);
                }

                const maxPossible = Math.min(
                    maxTrades - tradesDone,
                    Math.floor(haveIn1 / (in1.count || 1)),
                    limitByIn2,
                    Math.max(1, (tr.maximumNbTradeUses ?? 12) - (tr.nbTradeUses ?? 0))
                );
                if (maxPossible <= 0) continue;

                try {
                    await bot.trade?.(win, idx, maxPossible);
                    tradesDone += maxPossible;
                } catch {
                    // ignore individual trade error
                }
            }
        } finally {
            try { await win.close?.(); } catch { /* ignore */ }
        }
    }

    if (mode === 'inspect') {
        return makeSkillResult({
            ok: offerSummary.length > 0,
            code: offerSummary.length > 0 ? SKILL_CODES.OK : SKILL_CODES.NOT_FOUND,
            offers: offerSummary,
            skippedNitwitOrBaby,
            message: offerSummary.length > 0
                ? `Доступные торги жителей (${offerSummary.length}): ${offerSummary.slice(0, 6).join('; ')}.`
                : 'У ближайших жителей сейчас нет активных (незаблокированных) торгов.',
        });
    }

    return makeSkillResult({
        ok: tradesDone > 0,
        code: tradesDone > 0 ? SKILL_CODES.OK : SKILL_CODES.NOT_FOUND,
        tradesDone,
        skippedNitwitOrBaby,
        message: tradesDone > 0
            ? `Выполнил сделок с жителями: ${tradesDone} шт.`
            : `Подходящих доступных сделок${targetItem ? ` (${ruLabel(targetItem)})` : ''} не найдено или не хватает ресурсов.`,
    });
}

/**
 * Бартер с пиглинами: только взрослый piglin (!isBaby, не piglin_brute!), золотая броня,
 * дистанция 2.5-3.5 бл., кидать строго по 1 gold_ingot и игнорировать gold_ingot в pickupItems.
 */
export async function barterWithPiglinsSmart(bot, goldCount = 8, opts = {}) {
    const goal = Math.max(1, Math.min(64, Number(goldCount) || 8));
    const haveGold = (bot.inventory?.items?.() || [])
        .filter(i => i.name === 'gold_ingot')
        .reduce((s, i) => s + (i.count || 1), 0);
    if (haveGold <= 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.MISSING_ITEM,
            message: 'У меня нет золотых слитков (gold_ingot) для бартера с пиглинами.',
        });
    }

    // Надеваем 1 золотую броню, если есть
    await ensureGoldArmorForPiglins(bot, 24).catch(() => {});

    // Ищем строго взрослого обычного пиглина (НЕ piglin_brute и НЕ детёныш!)
    const piglins = Object.values(bot.entities || {})
        .filter(e =>
            e && e !== bot.entity && e.position &&
            e.name === 'piglin' &&
            !(e.isBaby === true || e.metadata?.[17] === true)
        )
        .map(e => ({ ent: e, d: bot.entity.position.distanceTo(e.position) }))
        .filter(x => x.d <= 24)
        .sort((a, b) => a.d - b.d);

    if (piglins.length === 0) {
        return makeSkillResult({
            ok: false,
            code: SKILL_CODES.NOT_FOUND,
            message: 'Рядом нет взрослого обычного пиглина для бартера (брутальных и детёнышей пропускаю).',
        });
    }

    const piglin = piglins[0].ent;
    const dist = bot.entity.position.distanceTo(piglin.position);
    if (dist > 3.5 || dist < 2.2) {
        await walkToNear(bot, piglin.position, 2.8, 6000);
    }

    const toToss = Math.min(goal, haveGold);
    let tossed = 0;
    // Пиглин осматривает слиток 6 сек (120 тиков) перед выбросом лута бартера
    const waitMs = Number(opts.barterWaitMs ?? 6200);

    for (let i = 0; i < toToss; i++) {
        if (bot.interrupt_code) break;
        const goldStack = (bot.inventory?.items?.() || []).find(it => it.name === 'gold_ingot');
        if (!goldStack) break;
        try {
            await bot.lookAt?.(piglin.position.offset(0, 1.4, 0), true);
            await bot.toss?.(goldStack.type, null, 1);
            tossed++;
        } catch {
            break;
        }
        await new Promise(r => setTimeout(r, waitMs));
        // Подбираем выпавший лут бартера, строго игнорируя gold_ingot!
        await pickupItems(bot, null, 6, { ignoreItems: ['gold_ingot'] }).catch(() => {});
    }

    return makeSkillResult({
        ok: tossed > 0,
        code: tossed > 0 ? SKILL_CODES.OK : SKILL_CODES.FAILED,
        tossed,
        message: tossed > 0
            ? `Обменял с пиглином ${tossed} золотых слитков и собрал лут.`
            : 'Не удалось провести бартер с пиглином.',
    });
}
