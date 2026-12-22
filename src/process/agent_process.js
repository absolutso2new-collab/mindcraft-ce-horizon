import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { logoutAgent } from '../mindcraft/mindserver.js';

const init_agent_path = fileURLToPath(new URL('./init_agent.js', import.meta.url));

export class AgentProcess {
    constructor(name, port, process_token) {
        this.name = name;
        this.port = port;
        this.process_token = process_token;
        this.last_restart = 0;
        this.recentCrashTimes = [];
        this._stopping = false;
    }

    start(load_memory=false, init_message=null, count_id=0) {
        if (this._restartTimer) {
            clearTimeout(this._restartTimer);
            this._restartTimer = null;
        }
        this.count_id = count_id;
        this.running = true;
        this._stopping = false;
        this._restarting = false;

        let args = [init_agent_path, this.name];
        args.push('-n', this.name);
        args.push('-c', count_id);
        if (load_memory)
            args.push('-l', load_memory);
        if (init_message)
            args.push('-m', init_message);
        args.push('-p', this.port);

        const agentEnv = { ...process.env, MINDCRAFT_AGENT_TOKEN: this.process_token };
        delete agentEnv.MINDCRAFT_CONTROL_TOKEN;
        const agentProcess = spawn(process.execPath, args, {
            stdio: 'inherit',
            stderr: 'inherit',
            env: agentEnv,
        });

        agentProcess.on('exit', (code, signal) => {
            console.log(`Agent process exited with code ${code} and signal ${signal}`);
            if (this.process !== agentProcess) return;
            this.running = false;
            logoutAgent(this.name);

            if (code === 4) {
                console.log(`Ending task`);
                process.exit(code);
            }

            if (code !== 0 && signal !== 'SIGINT' && !this._stopping) {
                const now = Date.now();
                this.recentCrashTimes = this.recentCrashTimes.filter(t => now - t < 20000);
                this.recentCrashTimes.push(now);
                if (this.recentCrashTimes.length >= 5) {
                    console.error(`Agent process crashed ${this.recentCrashTimes.length} times in 20s and will not be restarted.`);
                    return;
                }
                let isHorizonMode = false;
                try {
                    isHorizonMode = Boolean(JSON.parse(process.env.SETTINGS_JSON || '{}')?.horizon_mode);
                } catch {
                    // ignore malformed SETTINGS_JSON
                }
                this.last_restart = now;
                console.log('Restarting agent...');
                if (this._restartTimer) clearTimeout(this._restartTimer);
                this._restartTimer = setTimeout(() => {
                    this._restartTimer = null;
                    if (!this._stopping) {
                        this.start(!isHorizonMode, isHorizonMode ? null : 'Agent process restarted.', count_id);
                    }
                }, 1500);
            }
        });

        agentProcess.on('error', (err) => {
            console.error('Agent process error:', err);
            if (this.process === agentProcess) {
                this.running = false;
                logoutAgent(this.name);
            }
        });

        this.process = agentProcess;
    }

    stop() {
        this._stopping = true;
        if (this._restartTimer) {
            clearTimeout(this._restartTimer);
            this._restartTimer = null;
        }
        if (!this.running || !this.process) return;
        this.process.kill('SIGINT');
    }

    forceRestart() {
        if (this._restarting) return;
        this._restarting = true;
        let isHorizonMode = false;
        try {
            isHorizonMode = Boolean(JSON.parse(process.env.SETTINGS_JSON || '{}')?.horizon_mode);
        } catch { /* ignore */ }
        const restartArgs = [!isHorizonMode, isHorizonMode ? null : 'Agent process restarted.', this.count_id];

        if (this.running && this.process && !this.process.killed) {
            console.log(`Agent process for ${this.name} is still running. Attempting to force restart.`);
            const proc = this.process;
            const restartTimeout = setTimeout(() => {
                console.warn(`Agent ${this.name} did not stop in time. Sending SIGKILL.`);
                try { proc.kill('SIGKILL'); } catch { /* ignore */ }
            }, 5000);

            proc.once('exit', () => {
                clearTimeout(restartTimeout);
                this._restarting = false;
                console.log(`Stopped hanging agent ${this.name}. Now restarting.`);
                this.start(...restartArgs);
            });
            this.stop(); // sends SIGINT
        } else {
            this._restarting = false;
            this.start(...restartArgs);
        }
    }
}
