export const SHORTCUTS_STORAGE_KEY = 'customShortcuts';
export const TOUCH_GESTURES_STORAGE_KEY = 'customTouchGestures';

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

export const DEFAULT_TOUCH_GESTURES = {
    hints: 'threeFingerTap',
    passedTests: 'off'
};

const VALID_TOUCH_GESTURES = new Set(['off', 'threeFingerTap']);

function sanitizeTouchGesture(value, fallback) {
    return typeof value === 'string' && VALID_TOUCH_GESTURES.has(value) ? value : fallback;
}

export async function getTouchGesturesConfig() {
    const data = await chrome.storage.local.get(TOUCH_GESTURES_STORAGE_KEY);
    const saved = data[TOUCH_GESTURES_STORAGE_KEY] || {};
    return {
        hints: sanitizeTouchGesture(saved.hints, DEFAULT_TOUCH_GESTURES.hints),
        passedTests: sanitizeTouchGesture(saved.passedTests, DEFAULT_TOUCH_GESTURES.passedTests)
    };
}

const THREE_FINGER_TAP_MAX_DURATION = 350;
const THREE_FINGER_CHORD_WINDOW = 180;
const THREE_FINGER_MOVE_TOLERANCE = 12;

export function installTouchGestures({ getConfig, onAction }) {
    let sequence = null;
    const activeTouches = new Map();

    function resetSequence() {
        sequence = null;
        activeTouches.clear();
    }

    function handleTouchStart(e) {
        const now = performance.now();

        if (activeTouches.size === 0) {
            sequence = {
                startTime: now,
                maxTouches: 0,
                moved: false,
                invalid: false,
                hadLift: false
            };
        }

        if (!sequence) return;

        if (sequence.hadLift) {
            sequence.invalid = true;
        }

        for (const touch of e.changedTouches) {
            activeTouches.set(touch.identifier, { x: touch.clientX, y: touch.clientY });
        }

        sequence.maxTouches = Math.max(sequence.maxTouches, activeTouches.size);

        if (activeTouches.size > 3) {
            sequence.invalid = true;
        }
        if (activeTouches.size > 1 && now - sequence.startTime > THREE_FINGER_CHORD_WINDOW) {
            sequence.invalid = true;
        }
    }

    function handleTouchMove(e) {
        if (!sequence) return;

        if (e.touches.length > 3) {
            sequence.invalid = true;
        }

        for (const touch of e.changedTouches) {
            const start = activeTouches.get(touch.identifier);
            if (!start) continue;
            const dx = touch.clientX - start.x;
            const dy = touch.clientY - start.y;
            if (dx * dx + dy * dy > THREE_FINGER_MOVE_TOLERANCE * THREE_FINGER_MOVE_TOLERANCE) {
                sequence.moved = true;
            }
        }
    }

    function handleTouchEnd(e) {
        if (!sequence) return;

        for (const touch of e.changedTouches) {
            activeTouches.delete(touch.identifier);
        }

        const chordLooksValid =
            sequence.maxTouches === 3 &&
            !sequence.moved &&
            !sequence.invalid;

        if (chordLooksValid && e.cancelable) {
            e.preventDefault();
        }

        if (activeTouches.size > 0) {
            sequence.hadLift = true;
            return;
        }

        const now = performance.now();
        const isThreeFingerTap =
            chordLooksValid &&
            now - sequence.startTime <= THREE_FINGER_TAP_MAX_DURATION;

        if (isThreeFingerTap) {
            const config = getConfig?.() || {};
            const actions = Object.entries(config)
                .filter(([, gesture]) => gesture === 'threeFingerTap')
                .map(([action]) => action);

            for (const action of actions) {
                try {
                    Promise.resolve(onAction(action)).catch((err) => {
                        console.warn('Touch gesture action error:', err);
                    });
                } catch (err) {
                    console.warn('Touch gesture action error:', err);
                }
            }
        }

        resetSequence();
    }

    function handleTouchCancel() {
        resetSequence();
    }

    const listenerOptions = { capture: true };
    document.addEventListener('touchstart', handleTouchStart, { ...listenerOptions, passive: true });
    document.addEventListener('touchmove', handleTouchMove, { ...listenerOptions, passive: true });
    document.addEventListener('touchend', handleTouchEnd, { ...listenerOptions, passive: false });
    document.addEventListener('touchcancel', handleTouchCancel, { ...listenerOptions, passive: true });

    return () => {
        document.removeEventListener('touchstart', handleTouchStart, listenerOptions);
        document.removeEventListener('touchmove', handleTouchMove, listenerOptions);
        document.removeEventListener('touchend', handleTouchEnd, listenerOptions);
        document.removeEventListener('touchcancel', handleTouchCancel, listenerOptions);
    };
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