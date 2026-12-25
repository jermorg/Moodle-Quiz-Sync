import {
    PERSONAL_TESTS_KEY,
    ACTIVE_PROFILE_KEY,
    getCachedPersonalTests,
    toggleManualTestStatus,
    pullProfileFromServer,
    forceSyncAll,
    getSyncConfig,
    saveSyncConfig,
    clearSyncConfig,
    testServerConnection,
    pullFromServer
} from './shared/sync.js';

import {
    SHORTCUTS_STORAGE_KEY,
    TOUCH_GESTURES_STORAGE_KEY,
    DEFAULT_SHORTCUTS,
    DEFAULT_TOUCH_GESTURES,
    formatShortcut,
    formatModifiersPreview,
    parseKeyboardEvent,
    matchesShortcut,
    getShortcutsConfig,
    getTouchGesturesConfig
} from './shared/shortcuts.js';

import { escapeHtml, formatScore } from './shared/utils.js';

const $id = (id) => document.getElementById(id);
const toggleEl = (el, show) => {
    if (el) el.style.display = show ? '' : 'none';
};

{
    const versionEl = $id('appVersion');
    const { version } = chrome.runtime.getManifest();
    versionEl.textContent = `v${version}`;
    versionEl.title = `Moodle Quiz Sync — версія ${version}`;
}

const FEATURE_FLAGS = [
    { key: 'hintsEnabled', elId: 'optHintsEnabled', defaultVal: true },
    { key: 'showPassedTests', elId: 'optShowPassedTests', defaultVal: true }
];

const SHORTCUT_ACTIONS = {
    hints: { btnId: 'shortcutHintsBtn', storageKey: 'hintsEnabled' },
    passedTests: { btnId: 'shortcutPassedBtn', storageKey: 'showPassedTests' }
};

const TOUCH_GESTURE_SELECT_IDS = {
    hints: 'touchGestureHints',
    passedTests: 'touchGesturePassedTests'
};

let isConnected = false;
let currentView = 'dashboard';
let currentFilter = 'all';
let searchQuery = '';
const expandedCourses = new Set();

let activeShortcuts = {
    hints: { ...DEFAULT_SHORTCUTS.hints },
    passedTests: { ...DEFAULT_SHORTCUTS.passedTests }
};
let activeTouchGestures = { ...DEFAULT_TOUCH_GESTURES };
let recordingAction = null;

function formatTime(ts) {
    if (!ts) return 'ще не було';
    return new Date(ts).toLocaleTimeString('uk-UA', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

function cleanDisplayTitle(str) {
    return String(str || '')
        .replace(/\s+\)/g, ')')
        .replace(/\(\s+/g, '(')
        .replace(/\s+/g, ' ')
        .trim();
}

function getHostLabel(url) {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}

async function getActiveTabOrigin() {
    try {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.url && /^https?:\/\//i.test(tab.url)) {
            return new URL(tab.url).origin;
        }
    } catch {}
    return null;
}

async function getResolvedActiveProfile() {
    const [tabOrigin, storage] = await Promise.all([
        getActiveTabOrigin(),
        chrome.storage.local.get([ACTIVE_PROFILE_KEY, 'moodleOrigin'])
    ]);

    const profile = storage[ACTIVE_PROFILE_KEY] || null;
    if (profile?.siteUrl && profile?.userId && (!tabOrigin || tabOrigin === profile.siteUrl)) {
        return profile;
    }

    return {
        siteUrl: storage.moodleOrigin || tabOrigin || null,
        userId: null,
        userName: null
    };
}

function renderProfileCard(profile) {
    const titleEl = $id('profileTitle');
    const subEl = $id('profileSubtitle');
    const badgeEl = $id('profileIdBadge');

    if (profile?.userId) {
        titleEl.textContent = profile.userName ? cleanDisplayTitle(profile.userName) : 'Користувач Moodle';
        subEl.textContent = getHostLabel(profile.siteUrl);
        badgeEl.textContent = `ID: ${profile.userId}`;
        toggleEl(badgeEl, true);
    } else {
        titleEl.textContent = 'Профіль Moodle не визначено';
        subEl.textContent = profile?.siteUrl
            ? `Оновіть сторінку ${getHostLabel(profile.siteUrl)} або увійдіть в акаунт`
            : 'Відкрийте будь-яку сторінку Moodle для привʼязки';
        toggleEl(badgeEl, false);
    }
}

function renderShortcutButtons() {
    for (const [action, { btnId }] of Object.entries(SHORTCUT_ACTIONS)) {
        const btn = $id(btnId);
        const isRec = recordingAction === action;
        btn.classList.toggle('is-recording', isRec);
        btn.textContent = isRec ? 'Натисніть комбінацію...' : formatShortcut(activeShortcuts[action]);
    }
}

async function saveShortcutsConfig(nextConfig) {
    activeShortcuts = nextConfig;
    await chrome.storage.local.set({ [SHORTCUTS_STORAGE_KEY]: nextConfig });
    renderShortcutButtons();
}

function renderTouchGestureSelects() {
    for (const [action, selectId] of Object.entries(TOUCH_GESTURE_SELECT_IDS)) {
        const select = $id(selectId);
        select.value = activeTouchGestures[action] || 'off';
    }
}

async function saveTouchGesturesConfig(nextConfig) {
    activeTouchGestures = nextConfig;
    await chrome.storage.local.set({ [TOUCH_GESTURES_STORAGE_KEY]: nextConfig });
    renderTouchGestureSelects();
}

async function setTouchGesture(action, value) {
    const nextConfig = { ...activeTouchGestures, [action]: value };

    if (value !== 'off') {
        for (const otherAction of Object.keys(nextConfig)) {
            if (otherAction !== action && nextConfig[otherAction] === value) {
                nextConfig[otherAction] = 'off';
            }
        }
    }

    await saveTouchGesturesConfig(nextConfig);
}

function switchView(viewName) {
    if (!isConnected) viewName = 'settings';
    if (recordingAction) {
        recordingAction = null;
        renderShortcutButtons();
    }
    currentView = viewName;

    $id('dashboardView').classList.toggle('active', viewName === 'dashboard');
    $id('coursesView').classList.toggle('active', viewName === 'courses');
    $id('settingsView').classList.toggle('active', viewName === 'settings');
    $id('settingsToggleBtn').classList.toggle('active', viewName === 'settings' && isConnected);

    const showBack = isConnected && (viewName === 'courses' || viewName === 'settings');
    toggleEl($id('headerLeftMain'), !showBack);
    toggleEl($id('headerLeftBack'), showBack);

    if (viewName === 'courses') {
        $id('backViewTitle').textContent = 'Курси та тести';
        renderCoursesList();
    } else if (viewName === 'settings') {
        $id('backViewTitle').textContent = 'Налаштування';
    }
}

async function renderCoursesList() {
    const container = $id('coursesList');
    if (!isConnected) {
        container.innerHTML = '';
        return;
    }

    const profile = await getResolvedActiveProfile();
    const storage = await chrome.storage.local.get(['testsStats', 'coursesMap']);

    const testsStats = storage.testsStats || {};
    const coursesMap = storage.coursesMap || {};
    const personalTests = profile.userId
        ? await getCachedPersonalTests(profile.siteUrl, profile.userId)
        : {};

    let totalCount = 0;
    let completedCount = 0;
    let uncompletedCount = 0;
    const groupsMap = new Map();

    for (const testId of Object.keys(testsStats)) {
        const meta = testsStats[testId] || {};
        const personal = personalTests[testId] || null;
        const isCompleted = Boolean(personal);

        totalCount++;
        if (isCompleted) completedCount++;
        else uncompletedCount++;

        const courseId = meta.courseId ? String(meta.courseId) : '__unassigned__';
        const rawCourseName = meta.courseName
            || (meta.courseId && coursesMap[meta.courseId]?.name)
            || (courseId === '__unassigned__' ? 'Інші тести' : `Курс #${courseId}`);

        const courseName = cleanDisplayTitle(rawCourseName);
        const testName = cleanDisplayTitle(meta.name || `Тест #${testId}`);

        if (!groupsMap.has(courseId)) {
            groupsMap.set(courseId, {
                courseId,
                courseName,
                tests: [],
                totalInCourse: 0,
                completedInCourse: 0
            });
        }

        const group = groupsMap.get(courseId);
        group.totalInCourse++;
        if (isCompleted) group.completedInCourse++;

        if (currentFilter === 'completed' && !isCompleted) continue;
        if (currentFilter === 'uncompleted' && isCompleted) continue;

        if (searchQuery) {
            const q = searchQuery.toLowerCase();
            if (!courseName.toLowerCase().includes(q) && !testName.toLowerCase().includes(q)) {
                continue;
            }
        }

        group.tests.push({
            testId,
            testName,
            total: Number(meta.total) || 0,
            solved: Number(meta.solved) || 0,
            personal,
            isCompleted
        });
    }

    $id('countAll').textContent = totalCount;
    $id('countUncompleted').textContent = uncompletedCount;
    $id('countCompleted').textContent = completedCount;

    container.innerHTML = '';

    if (totalCount === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-title">Тестів у базі ще немає</div>
                <div class="empty-desc">Відкрийте сторінку будь-якого курсу в Moodle — список предметів і тестів підтягнеться автоматично.</div>
            </div>
        `;
        return;
    }

    const visibleGroups = Array.from(groupsMap.values())
        .filter((g) => g.tests.length > 0)
        .sort((a, b) => {
            if (a.courseId === '__unassigned__') return 1;
            if (b.courseId === '__unassigned__') return -1;

            const aDone = a.completedInCourse >= a.totalInCourse;
            const bDone = b.completedInCourse >= b.totalInCourse;
            if (aDone !== bDone) return aDone ? 1 : -1;

            return a.courseName.localeCompare(b.courseName, 'uk');
        });

    if (!visibleGroups.length) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-title">Нічого не знайдено</div>
                <div class="empty-desc">Спробуйте змінити вкладку або очистити пошук.</div>
            </div>
        `;
        return;
    }

    for (const group of visibleGroups) {
        group.tests.sort((a, b) => a.testName.localeCompare(b.testName, 'uk', { numeric: true }));

        const isExpanded = Boolean(searchQuery) || expandedCourses.has(group.courseId);
        const allCourseDone = group.totalInCourse > 0 && group.completedInCourse === group.totalInCourse;
        const progressPct = group.totalInCourse > 0
            ? Math.round((group.completedInCourse / group.totalInCourse) * 100)
            : 0;

        const card = document.createElement('section');
        card.className = `card course-card ${isExpanded ? 'is-expanded' : ''}`.trim();

        const progressLabel = allCourseDone
            ? `Усі ${group.totalInCourse} пройдено`
            : `${group.completedInCourse} з ${group.totalInCourse} пройдено`;

        const header = document.createElement('div');
        header.className = 'course-header';
        header.setAttribute('role', 'button');
        header.tabIndex = 0;
        header.innerHTML = `
            <div class="course-header-main">
                <div class="course-title-row">
                    <span class="course-title">${escapeHtml(group.courseName)}</span>
                    <span class="course-chevron" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="6 9 12 15 18 9"></polyline>
                        </svg>
                    </span>
                </div>
                <div class="course-progress-row">
                    <div class="progress-track">
                        <div class="progress-fill ${allCourseDone ? 'is-done' : ''}" style="width: ${progressPct}%;"></div>
                    </div>
                    <span class="course-progress-text ${allCourseDone ? 'is-done' : ''}">${progressLabel}</span>
                </div>
            </div>
        `;

        header.addEventListener('click', () => {
            if (expandedCourses.has(group.courseId)) expandedCourses.delete(group.courseId);
            else expandedCourses.add(group.courseId);
            card.classList.toggle('is-expanded');
        });

        const list = document.createElement('div');
        list.className = 'course-tests-list';

        for (const t of group.tests) {
            let rightBadgeHtml = '<span class="test-open-link">Відкрити ›</span>';
            if (t.isCompleted) {
                const p = t.personal;
                const hasScore = p.earned !== null && p.max !== null && p.max > 0;
                if (hasScore) {
                    const pct = Math.round((p.earned / p.max) * 100);
                    const scoreClass = pct >= 60 ? 'is-passed' : 'is-low';
                    rightBadgeHtml = `<span class="test-result-pill ${scoreClass}" title="Ваш результат: ${pct}%">${formatScore(p.earned)} / ${formatScore(p.max)}</span>`;
                } else {
                    rightBadgeHtml = '<span class="test-result-pill is-passed">Пройдено</span>';
                }
            }

            const dbSubtext = t.total > 0
                ? `Підказки в базі: ${t.solved} з ${t.total}`
                : 'Ще немає в базі';

            const toggleTitle = !profile.userId
                ? 'Відкрийте Moodle для привʼязки профілю'
                : (t.isCompleted ? 'Позначити як не пройдений' : 'Позначити як пройдений');

            const row = document.createElement('div');
            row.className = `test-row ${t.isCompleted ? 'is-completed' : 'is-uncompleted'}`;
            row.setAttribute('role', 'button');
            row.tabIndex = 0;
            row.title = 'Перейти до тесту в Moodle';
            row.innerHTML = `
                <button type="button" class="test-status-btn ${t.isCompleted ? 'is-done' : ''}" title="${escapeHtml(toggleTitle)}" aria-label="${escapeHtml(toggleTitle)}"></button>
                <div class="test-row-body">
                    <div class="test-row-title">${escapeHtml(t.testName)}</div>
                    <div class="test-row-sub">${dbSubtext}</div>
                </div>
                <div class="test-row-right">${rightBadgeHtml}</div>
            `;

            const statusBtn = row.querySelector('.test-status-btn');
            statusBtn.addEventListener('click', async (e) => {
                e.stopPropagation();
                if (!profile.userId) return;

                statusBtn.disabled = true;
                try {
                    await toggleManualTestStatus(profile.siteUrl, profile.userId, t.testId);
                    await renderCoursesList();
                } catch (err) {
                    console.warn(err);
                } finally {
                    statusBtn.disabled = false;
                }
            });

            row.addEventListener('click', () => openTestInMoodle(t.testId));
            list.appendChild(row);
        }

        card.append(header, list);
        container.appendChild(card);
    }
}

async function openTestInMoodle(testId) {
    const profile = await getResolvedActiveProfile();
    if (!profile.siteUrl) return;

    const targetUrl = `${profile.siteUrl}/mod/quiz/view.php?id=${encodeURIComponent(testId)}`;
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (activeTab?.id && activeTab.url?.startsWith(profile.siteUrl)) {
        await chrome.tabs.update(activeTab.id, { url: targetUrl });
    } else {
        await chrome.tabs.create({ url: targetUrl });
    }
    window.close();
}

async function refreshUI(preserveView = false) {
    const config = await getSyncConfig();
    isConnected = Boolean(config?.serverUrl && config?.token);

    const defaults = Object.fromEntries(FEATURE_FLAGS.map((f) => [f.key, f.defaultVal]));
    const flags = await chrome.storage.local.get(defaults);
    for (const { key, elId } of FEATURE_FLAGS) {
        $id(elId).checked = Boolean(flags[key]);
    }

    activeShortcuts = await getShortcutsConfig();
    renderShortcutButtons();
    activeTouchGestures = await getTouchGesturesConfig();
    renderTouchGestureSelects();

    const pill = $id('connPill');
    const connText = $id('connText');

    if (isConnected) {
        const { quizDatabase = {}, testsStats = {} } = await chrome.storage.local.get([
            'quizDatabase',
            'testsStats'
        ]);
        const profile = await getResolvedActiveProfile();

        $id('statQuestions').textContent = Object.keys(quizDatabase).length;
        $id('statTests').textContent = Object.keys(testsStats).length;
        renderProfileCard(profile);

        const host = getHostLabel(config.serverUrl);
        $id('serverUrl').value = config.serverUrl;
        $id('apiToken').value = config.token;

        pill.classList.add('online');
        pill.title = `Підключено до ${config.serverUrl}`;
        connText.textContent = `Онлайн · ${host}`;

        toggleEl($id('settingsToggleBtn'), true);
        toggleEl($id('disconnectBtn'), true);
        toggleEl($id('hintsSettingCard'), true);
        $id('connectBtn').textContent = 'Зберегти';
        $id('syncStatus').innerHTML =
            `Сервер: <b>${escapeHtml(host)}</b><br>Остання синхронізація: <b>${formatTime(config.lastSync)}</b>`;

        if (!preserveView) {
            switchView('dashboard');
        } else if (currentView === 'courses') {
            renderCoursesList();
        }
    } else {
        pill.classList.remove('online');
        pill.removeAttribute('title');
        connText.textContent = 'Офлайн';

        $id('statQuestions').textContent = '0';
        $id('statTests').textContent = '0';
        toggleEl($id('settingsToggleBtn'), false);
        toggleEl($id('disconnectBtn'), false);
        toggleEl($id('hintsSettingCard'), false);
        $id('connectBtn').textContent = 'Підключити';
        switchView('settings');
    }
}

document.addEventListener('DOMContentLoaded', async () => {
    await refreshUI();

    if (isConnected) {
        const profile = await getResolvedActiveProfile();
        Promise.all([
            pullFromServer(false),
            profile.userId ? pullProfileFromServer(profile.siteUrl, profile.userId, { force: true }) : Promise.resolve()
        ])
            .then(() => refreshUI(true))
            .catch(() => {});
    }

    const openCoursesCard = $id('openCoursesCard');
    openCoursesCard.addEventListener('click', () => {
        if (isConnected) switchView('courses');
    });
    openCoursesCard.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (isConnected) switchView('courses');
        }
    });

    $id('backToDashBtn').addEventListener('click', () => switchView('dashboard'));
    $id('settingsToggleBtn').addEventListener('click', () => {
        if (isConnected) switchView(currentView === 'settings' ? 'dashboard' : 'settings');
    });

    const searchInput = $id('courseSearchInput');
    const clearSearchBtn = $id('clearSearchBtn');
    searchInput.addEventListener('input', () => {
        searchQuery = searchInput.value.trim();
        toggleEl(clearSearchBtn, searchQuery.length > 0);
        renderCoursesList();
    });
    clearSearchBtn.addEventListener('click', () => {
        searchQuery = '';
        searchInput.value = '';
        searchInput.focus();
        toggleEl(clearSearchBtn, false);
        renderCoursesList();
    });

    const segButtons = document.querySelectorAll('.seg-btn');
    segButtons.forEach((btn) => {
        btn.addEventListener('click', () => {
            segButtons.forEach((b) => b.classList.remove('active'));
            btn.classList.add('active');
            currentFilter = btn.dataset.filter || 'all';
            renderCoursesList();
        });
    });

    for (const { key, elId } of FEATURE_FLAGS) {
        const checkbox = $id(elId);
        checkbox.addEventListener('change', () => {
            chrome.storage.local.set({ [key]: checkbox.checked });
        });
    }

    document.querySelectorAll('.shortcut-btn').forEach((btn) => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const action = btn.dataset.action;
            recordingAction = recordingAction === action ? null : action;
            toggleEl($id('settingsStatus'), false);
            renderShortcutButtons();
        });
    });

    document.querySelectorAll('.shortcut-reset-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const action = btn.dataset.action;
            recordingAction = null;
            toggleEl($id('settingsStatus'), false);
            await saveShortcutsConfig({
                ...activeShortcuts,
                [action]: { ...DEFAULT_SHORTCUTS[action] }
            });
        });
    });

    document.querySelectorAll('.gesture-select').forEach((select) => {
        select.addEventListener('change', async () => {
            await setTouchGesture(select.dataset.action, select.value);
        });
    });

    document.querySelectorAll('.gesture-reset-btn').forEach((btn) => {
        btn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const action = btn.dataset.action;
            await setTouchGesture(action, DEFAULT_TOUCH_GESTURES[action]);
        });
    });

    document.addEventListener('click', () => {
        if (recordingAction) {
            recordingAction = null;
            renderShortcutButtons();
        }
    });

    $id('toggleTokenVis').addEventListener('click', () => {
        const input = $id('apiToken');
        input.type = input.type === 'password' ? 'text' : 'password';
    });

    $id('connectBtn').addEventListener('click', async function () {
        const url = $id('serverUrl').value.trim();
        const token = $id('apiToken').value.trim();
        const statusEl = $id('settingsStatus');
        toggleEl(statusEl, true);

        if (!url || !token) {
            statusEl.textContent = 'Заповніть адресу сервера та токен.';
            return;
        }

        try {
            const parsedUrl = new URL(url);
            if (!['https:', 'http:'].includes(parsedUrl.protocol)) {
                throw new Error('Invalid protocol');
            }
        } catch {
            statusEl.textContent = 'Некоректна адреса сервера.';
            return;
        }

        this.disabled = true;
        this.textContent = 'Підключення...';
        try {
            const ping = await testServerConnection(url, token);
            await saveSyncConfig(url, token);
            await pullFromServer(true);

            const profile = await getResolvedActiveProfile();
            if (profile.userId) {
                await pullProfileFromServer(profile.siteUrl, profile.userId, { force: true }).catch(() => {});
            }

            await refreshUI(true);
            statusEl.innerHTML =
                `Підключено! На сервері: <b>${ping.totalQuestions}</b> питань у <b>${ping.totalTests || 0}</b> тестах.`;
            setTimeout(() => {
                toggleEl(statusEl, false);
                switchView('dashboard');
            }, 600);
        } catch (err) {
            statusEl.innerHTML = `<span style="color:#dc2626">Помилка: ${escapeHtml(err.message)}</span>`;
        } finally {
            this.disabled = false;
            this.textContent = isConnected ? 'Зберегти' : 'Підключити';
        }
    });

    $id('forceSyncBtn').addEventListener('click', async function () {
        const syncStatus = $id('syncStatus');
        this.disabled = true;
        this.textContent = 'Оновлення...';
        try {
            const profile = await getResolvedActiveProfile();
            const added = await forceSyncAll(profile);

            await refreshUI(true);
            syncStatus.innerHTML =
                `Кеш повністю оновлено з сервера (завантажено записів: <b>${added ?? 0}</b>).`;
        } catch (err) {
            syncStatus.innerHTML = `<span style="color:#dc2626">Помилка: ${escapeHtml(err.message)}</span>`;
        } finally {
            this.disabled = false;
            this.textContent = 'Оновити базу з сервера';
        }
    });

    $id('disconnectBtn').addEventListener('click', async () => {
        await clearSyncConfig();
        $id('serverUrl').value = '';
        $id('apiToken').value = '';
        toggleEl($id('settingsStatus'), false);
        await refreshUI();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;

        for (const { key, elId } of FEATURE_FLAGS) {
            if (changes[key]) $id(elId).checked = Boolean(changes[key].newValue);
        }
        if (changes[SHORTCUTS_STORAGE_KEY]) {
            getShortcutsConfig().then((cfg) => {
                activeShortcuts = cfg;
                renderShortcutButtons();
            });
        }
        if (changes[TOUCH_GESTURES_STORAGE_KEY]) {
            getTouchGesturesConfig().then((cfg) => {
                activeTouchGestures = cfg;
                renderTouchGestureSelects();
            });
        }
        if (changes[ACTIVE_PROFILE_KEY] || changes[PERSONAL_TESTS_KEY] || changes.quizDatabase || changes.testsStats) {
            refreshUI(true);
        }
    });

    document.addEventListener('keydown', async (e) => {
        const settingsStatus = $id('settingsStatus');

        if (recordingAction) {
            e.preventDefault();
            e.stopPropagation();

            if (e.code === 'Escape') {
                recordingAction = null;
                renderShortcutButtons();
                return;
            }

            if ((e.code === 'Backspace' || e.code === 'Delete') && !e.ctrlKey && !e.altKey && !e.shiftKey) {
                const targetAction = recordingAction;
                recordingAction = null;
                await saveShortcutsConfig({ ...activeShortcuts, [targetAction]: null });
                return;
            }

            const parsed = parseKeyboardEvent(e);
            if (parsed.status === 'pending') {
                $id(SHORTCUT_ACTIONS[recordingAction].btnId).textContent = formatModifiersPreview(e);
                return;
            }

            if (parsed.status === 'invalid') {
                toggleEl(settingsStatus, true);
                settingsStatus.innerHTML = `<span style="color:var(--oneui-amber)">${escapeHtml(parsed.reason)}</span>`;
                return;
            }

            const targetAction = recordingAction;
            const otherAction = targetAction === 'hints' ? 'passedTests' : 'hints';
            recordingAction = null;
            toggleEl(settingsStatus, false);

            const updated = { ...activeShortcuts, [targetAction]: parsed.shortcut };
            if (activeShortcuts[otherAction] && matchesShortcut(e, activeShortcuts[otherAction])) {
                updated[otherAction] = null;
            }

            await saveShortcutsConfig(updated);
            return;
        }

        if (e.repeat || e.target.matches('input, textarea, select')) return;

        for (const [action, { storageKey }] of Object.entries(SHORTCUT_ACTIONS)) {
            if (matchesShortcut(e, activeShortcuts[action])) {
                e.preventDefault();
                const current = await chrome.storage.local.get({ [storageKey]: true });
                await chrome.storage.local.set({ [storageKey]: !current[storageKey] });
                return;
            }
        }
    });
});
