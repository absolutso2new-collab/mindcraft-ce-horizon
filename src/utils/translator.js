import translate from 'google-translate-api-x';
import settings from '../agent/settings.js';

const TRANSLATE_TIMEOUT_MS = 3000;

function shouldSkipTranslate() {
    if (process.env.HORIZON_SKIP_TRANSLATE === '1' || settings.horizon_script_only) {
        return true;
    }
    const lang = String(settings.language || '').trim().toLowerCase();
    return !lang || lang === 'en' || lang === 'english';
}

async function translateWithTimeout(message, to) {
    let timerId = null;
    const timer = new Promise((_, reject) => {
        timerId = setTimeout(() => reject(new Error('translate timeout')), TRANSLATE_TIMEOUT_MS);
        timerId?.unref?.();
    });
    try {
        const translation = await Promise.race([
            translate(message, { to }),
            timer,
        ]);
        return translation?.text || message;
    } finally {
        if (timerId !== null) clearTimeout(timerId);
    }
}

export async function handleTranslation(message) {
    if (shouldSkipTranslate()) return message;
    try {
        return await translateWithTimeout(message, String(settings.language));
    } catch {
        return message;
    }
}

export async function handleEnglishTranslation(message) {
    if (shouldSkipTranslate()) return message;
    try {
        return await translateWithTimeout(message, 'english');
    } catch {
        return message;
    }
}
