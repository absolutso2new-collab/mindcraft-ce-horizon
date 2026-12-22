// Opt-in integration check for Horizon behaviors on a real vanilla world (no model API calls).
// Usage: MC_TEST_SERVER_JAR=/path/to/server.jar node tests/live/horizon_scenarios.js [--port=55919]
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import rootSettings from '../../settings.js';
import { setSettings } from '../../src/agent/settings.js';

const port = Number(process.argv.find(a => a.startsWith('--port='))?.split('=')[1] || 55919);
const jar = path.resolve(process.env.MC_TEST_SERVER_JAR || 'server_data/local-test/server.jar');
if (!existsSync(jar)) {
    throw new Error('Set MC_TEST_SERVER_JAR to a Minecraft Java server jar to run live Horizon scenarios.');
}

const dir = path.resolve(`server_data/horizon-verify-${Date.now()}`);
mkdirSync(dir, { recursive: true });
writeFileSync(path.join(dir, 'eula.txt'), 'eula=true\n');
writeFileSync(
    path.join(dir, 'server.properties'),
    `server-ip=127.0.0.1\nserver-port=${port}\nonline-mode=false\nenforce-secure-profile=false\nlevel-type=minecraft:flat\ngamemode=survival\ndifficulty=normal\nspawn-protection=0\nview-distance=4\nsimulation-distance=4\nmax-tick-time=120000\npause-when-empty-seconds=0\n`
);

const java = process.env.MC_TEST_JAVA || 'java';
const server = spawn(java, ['-Djava.net.preferIPv4Stack=true', '-Xms256M', '-Xmx1G', '-jar', jar, 'nogui'], {
    cwd: dir,
    stdio: ['pipe', 'pipe', 'pipe'],
});

let log = '';
let bot;
const results = [];
server.stdout.on('data', d => { log += d; });
server.stderr.on('data', d => { log += d; });

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(check, timeout = 30000) {
    const start = Date.now();
    while (!check()) {
        if (Date.now() - start > timeout) throw new Error(`Timed out. Server log tail:\n${log.slice(-1800)}`);
        await delay(50);
    }
}
async function command(text) {
    server.stdin.write(`${text}\n`);
    await delay(180);
}
async function scenario(name, fn) {
    const started = Date.now();
    await fn();
    const res = { name, status: 'passed', durationMs: Date.now() - started };
    results.push(res);
    console.log(JSON.stringify(res));
}

try {
    await waitFor(() => log.includes('Done ('), 90000);
    setSettings({
        ...rootSettings,
        host: '127.0.0.1',
        port,
        minecraft_version: '1.21.11',
        auth: 'offline',
        horizon_mode: true,
        horizon_script_only: true,
    });

    const { initBot } = await import('../../src/utils/mcdata.js');
    const { ActionManager } = await import('../../src/agent/action_manager.js');
    const {
        installHorizonReflexes,
        chopTreesNatural,
        fightMobSmart,
        craftSmart,
        excavateSpace,
    } = await import('../../src/horizon/horizon_skills.js');

    bot = initBot('HorizonVerify');
    bot.on('error', err => console.error('Bot error:', err.message));
    await once(bot, 'spawn');
    bot.modes = { pause: () => {}, unpause: () => {}, isOn: () => false };

    const agent = {
        name: 'HorizonVerify',
        bot,
        clearBotLogs: () => {
            bot.output = '';
            bot.interrupt_code = false;
        },
        requestInterrupt: () => {
            bot.interrupt_code = true;
            bot.stopDigging();
            bot.pathfinder.setGoal(null);
            bot.clearControlStates();
        },
        openChat: msg => console.log('[HorizonChat]', msg),
    };
    agent.actions = new ActionManager(agent);
    installHorizonReflexes(agent);

    await command('fill -16 69 -16 16 69 16 stone');
    await command('fill -16 70 -16 16 79 16 air');
    await command('tp HorizonVerify 0.5 70 0.5');
    await delay(700);

    await scenario('water escape: bot swims up and climbs onto shore instead of drowning', async () => {
        await command('fill 4 67 4 7 69 7 water');
        await command('tp HorizonVerify 5.5 67.2 5.5');
        await waitFor(() => bot.entity.position.y >= 69.5, 12000);
    });

    await scenario('natural tree chop: chops oak trunk bottom-up and picks up logs', async () => {
        await command('tp HorizonVerify 0.5 70 0.5');
        await command('give HorizonVerify iron_axe 1');
        await command('fill 3 70 0 3 73 0 oak_log');
        const res = await agent.actions.runAction('live:chop', () => chopTreesNatural(bot, 'oak_log', 4), { timeout: 1 });
        assert.equal(res.status, 'ok');
        const logs = bot.inventory.items().filter(i => i.name === 'oak_log').reduce((s, i) => s + i.count, 0);
        assert.ok(logs >= 4, `Expected >=4 oak_log, got ${logs}`);
    });

    await scenario('creeper combat: hit-and-step-back defeats creeper without explosion', async () => {
        await command('tp HorizonVerify 0.5 70 0.5');
        await command('give HorizonVerify diamond_sword 1');
        await command('summon creeper 4.5 70 0.5');
        const res = await agent.actions.runAction('live:creeper', () => fightMobSmart(bot, 'creeper', 1, 16), { timeout: 1 });
        assert.equal(res.status, 'ok');
    });

    await scenario('smart craft: crafts wooden_pickaxe from logs in inventory', async () => {
        await command('tp HorizonVerify 0.5 70 0.5');
        await command('clear HorizonVerify');
        await command('give HorizonVerify oak_log 3');
        await delay(300);
        const res = await agent.actions.runAction('live:craft', () => craftSmart(bot, 'wooden_pickaxe', 1, null, true), { timeout: 1 });
        assert.equal(res.status, 'ok');
        assert.ok(bot.inventory.items().some(i => i.name === 'wooden_pickaxe'));
    });

    await scenario('excavate pit: digs 3x3x2 pit cleanly', async () => {
        await command('tp HorizonVerify 0.5 70 0.5');
        await command('give HorizonVerify iron_pickaxe 1');
        const res = await agent.actions.runAction('live:pit', () => excavateSpace(bot, 3, 3, 2, 'pit'), { timeout: 1 });
        assert.equal(res.status, 'ok');
    });

    console.log(JSON.stringify({ total: results.length, passed: results.length }));
} finally {
    bot?.quit?.();
    server.stdin.write('stop\n');
    await delay(1000);
    server.kill('SIGKILL');
    try {
        rmSync(dir, { recursive: true, force: true });
    } catch {
        // ignore temp cleanup errors
    }
}
