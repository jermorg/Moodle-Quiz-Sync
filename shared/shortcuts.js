export const SHORTCUTS_STORAGE_KEY = 'customShortcuts';

export const DEFAULT_SHORTCUTS = {
    hints: {
        ctrl: false,
        alt: true,
        shift: true,
        meta: false,
        code: 'KeyH'
    },
    passedTests: {
        ctrl: false,
        alt: true,
        shift: true,
        meta: false,
        code: 'KeyP'
    }
};

const MODIFIER_CODES = new Set([
    'ControlLeft', 'ControlRight',
    'AltLeft', 'AltRight',
    'ShiftLeft', 'ShiftRight',
    'MetaLeft', 'MetaRight',
    'CapsLock', 'NumLock', 'ScrollLock',
    'Tab', 'ContextMenu'
]);

const CODE_LABELS = {
    Backquote: '`',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Backslash: '\\',
    Semicolon: ';',
    Quote: "'",
    Comma: ',',
    Period: '.',
    Slash: '/',
    Space: 'Space',
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→'
};

export function formatKeyCode(code) {
    if (!code) return '';
    if (code.startsWith('Key')) return code.slice(3);
    if (code.startsWith('Digit')) return code.slice(5);
    if (code.startsWith('Numpad')) return 'Num ' + code.slice(6);
    return CODE_LABELS[code] || code;
}

export function formatShortcut(shortcut) {
    if (!shortcut || !shortcut.code) return 'Не задано';

    const parts = [];
    if (shortcut.ctrl) parts.push('Ctrl');
    if (shortcut.alt) parts.push('Alt');
    if (shortcut.shift) parts.push('Shift');
    if (shortcut.meta) parts.push('Win');
    parts.push(formatKeyCode(shortcut.code));

    return parts.join(' + ');
}

export function formatModifiersPreview(e) {
    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Win');
    return parts.length ? `${parts.join(' + ')} + ...` : 'Натисніть комбінацію...';
}

export function parseKeyboardEvent(e) {
    if (MODIFIER_CODES.has(e.code)) {
        return { status: 'pending' };
    }

    const hasModifier = e.ctrlKey || e.altKey || e.shiftKey || e.metaKey;
    const isFunctionKey = /^F([1-9]|1[0-2])$/.test(e.code);

    if (!hasModifier && !isFunctionKey) {
        return {
            status: 'invalid',
            reason: 'Додайте Ctrl, Alt або Shift (або використайте F1–F12)'
        };
    }

    const isBrowserReserved =
        (e.ctrlKey && !e.altKey && !e.shiftKey && ['KeyW', 'KeyT', 'KeyN', 'KeyR', 'Tab'].includes(e.code)) ||
        (e.altKey && !e.ctrlKey && e.code === 'F4');

    if (isBrowserReserved) {
        return {
            status: 'invalid',
            reason: 'Ця комбінація зарезервована браузером'
        };
    }

    return {
        status: 'valid',
        shortcut: {
            ctrl: Boolean(e.ctrlKey),
            alt: Boolean(e.altKey),
            shift: Boolean(e.shiftKey),
            meta: Boolean(e.metaKey),
            code: e.code
        }
    };
}

export function matchesShortcut(e, shortcut) {
    if (!shortcut || !shortcut.code) return false;
    return (
        e.code === shortcut.code &&
        Boolean(e.ctrlKey) === Boolean(shortcut.ctrl) &&
        Boolean(e.altKey) === Boolean(shortcut.alt) &&
        Boolean(e.shiftKey) === Boolean(shortcut.shift) &&
        Boolean(e.metaKey) === Boolean(shortcut.meta)
    );
}

export async function getShortcutsConfig() {
    const data = await chrome.storage.local.get(SHORTCUTS_STORAGE_KEY);
    const saved = data[SHORTCUTS_STORAGE_KEY];
    if (!saved) {
        return {
            hints: { ...DEFAULT_SHORTCUTS.hints },
            passedTests: { ...DEFAULT_SHORTCUTS.passedTests }
        };
    }
    return {
        hints: saved.hints !== undefined ? saved.hints : { ...DEFAULT_SHORTCUTS.hints },
        passedTests: saved.passedTests !== undefined ? saved.passedTests : { ...DEFAULT_SHORTCUTS.passedTests }
    };
}