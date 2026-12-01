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
    DEFAULT_SHORTCUTS,
    formatShortcut,
    formatModifiersPreview,
    parseKeyboardEvent,
    matchesShortcut,
    getShortcutsConfig
} from './shared/shortcuts.js';

const DEFAULT_MOODLE_ORIGIN = 'https://dist.nupp.edu.ua';

let isConnected = false;
let currentView = 'dashboard';
let currentFilter = 'all';
let searchQuery = '';
const expandedCourses = new Set();

let activeShortcuts = {
    hints: { ...DEFAULT_SHORTCUTS.hints },
    passedTests: { ...DEFAULT_SHORTCUTS.passedTests }
};
let recordingAction = null;

function formatTime(ts) {
    if (!ts) return 'ще не було';
    return new Date(ts).toLocaleTimeString('uk-UA', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

function formatScore(num) {
    if (num === null || num === undefined || Number.isNaN(num)) return '';
    return Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/\.?0+$/, '');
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

function escapeHtml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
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
    const fallbackOrigin = tabOrigin || storage.moodleOrigin || DEFAULT_MOODLE_ORIGIN;

    if (profile?.siteUrl && profile?.userId) {
        if (!tabOrigin || tabOrigin === profile.siteUrl) {
            return profile;
        }
    }

    return {
        siteUrl: fallbackOrigin,
        userId: null,
        userName: null
    };
}

function renderProfileCard(profile) {
    const host = getHostLabel(profile.siteUrl || DEFAULT_MOODLE_ORIGIN);

    if (profile?.userId) {
        const displayName = profile.userName ? cleanDisplayTitle(profile.userName) : 'Користувач Moodle';
        $('#profileTitle').text(displayName);
        $('#profileSubtitle').text(host);
        $('#profileIdBadge').text(`ID: ${profile.userId}`).show();
    } else {
        $('#profileTitle').text('Профіль Moodle не визначено');
        $('#profileSubtitle').text(`Оновіть сторінку ${host} або увійдіть в акаунт`);
        $('#profileIdBadge').hide();
    }
}

function renderShortcutButtons() {
    $('#shortcutHintsBtn')
        .toggleClass('is-recording', recordingAction === 'hints')
        .text(
            recordingAction === 'hints'
                ? 'Натисніть комбінацію...'
                : formatShortcut(activeShortcuts.hints)
        );

    $('#shortcutPassedBtn')
        .toggleClass('is-recording', recordingAction === 'passedTests')
        .text(
            recordingAction === 'passedTests'
                ? 'Натисніть комбінацію...'
                : formatShortcut(activeShortcuts.passedTests)
        );
}

async function saveShortcutsConfig(nextConfig) {
    activeShortcuts = nextConfig;
    await chrome.storage.local.set({ [SHORTCUTS_STORAGE_KEY]: nextConfig });
    renderShortcutButtons();
}

function switchView(viewName) {
    if (!isConnected) {
        viewName = 'settings';
    }
    if (recordingAction) {
        recordingAction = null;
        renderShortcutButtons();
    }
    currentView = viewName;

    $('#dashboardView').toggleClass('active', viewName === 'dashboard');
    $('#coursesView').toggleClass('active', viewName === 'courses');
    $('#settingsView').toggleClass('active', viewName === 'settings');
    $('#settingsToggleBtn').toggleClass('active', viewName === 'settings' && isConnected);

    const showBack = isConnected && (viewName === 'courses' || viewName === 'settings');
    $('#headerLeftMain').toggle(!showBack);
    $('#headerLeftBack').toggle(showBack);

    if (viewName === 'courses') {
        $('#backViewTitle').text('Курси та тести');
        renderCoursesList();
    } else if (viewName === 'settings') {
        $('#backViewTitle').text('Налаштування');
    }
}

async function renderCoursesList() {
    if (!isConnected) {
        $('#coursesList').empty();
        return;
    }

    const profile = await getResolvedActiveProfile();
    const storage = await chrome.storage.local.get(['testsStats', 'coursesMap']);

    const testsStats = storage.testsStats || {};
    const coursesMap = storage.coursesMap || {};
    const personalTests = profile.userId
        ? await getCachedPersonalTests(profile.siteUrl, profile.userId)
        : {};

    const allTestIds = Object.keys(testsStats);
    let totalCount = 0;
    let completedCount = 0;
    let uncompletedCount = 0;

    const groupsMap = new Map();

    for (const testId of allTestIds) {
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
            const matchCourse = courseName.toLowerCase().includes(q);
            const matchTest = testName.toLowerCase().includes(q);
            if (!matchCourse && !matchTest) continue;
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

    $('#countAll').text(totalCount);
    $('#countUncompleted').text(uncompletedCount);
    $('#countCompleted').text(completedCount);

    const $container = $('#coursesList').empty();

    if (totalCount === 0) {
        $container.html(`
            <div class="empty-state">
                <div class="empty-title">Тестів у базі ще немає</div>
                <div class="empty-desc">Відкрийте сторінку будь-якого курсу в Moodle — список предметів і тестів підтягнеться автоматично.</div>
            </div>
        `);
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
        $container.html(`
            <div class="empty-state">
                <div class="empty-title">Нічого не знайдено</div>
                <div class="empty-desc">Спробуйте змінити вкладку або очистити пошук.</div>
            </div>
        `);
        return;
    }

    for (const group of visibleGroups) {
        group.tests.sort((a, b) => a.testName.localeCompare(b.testName, 'uk', { numeric: true }));

        const isExpanded = Boolean(searchQuery) || expandedCourses.has(group.courseId);
        const allCourseDone = group.totalInCourse > 0 && group.completedInCourse === group.totalInCourse;
        const progressPct = group.totalInCourse > 0
            ? Math.round((group.completedInCourse / group.totalInCourse) * 100)
            : 0;

        const $card = $('<section>')
            .addClass(`card course-card ${isExpanded ? 'is-expanded' : ''}`);

        const progressLabel = allCourseDone
            ? `Усі ${group.totalInCourse} пройдено`
            : `${group.completedInCourse} з ${group.totalInCourse} пройдено`;

        const $header = $(`
            <div class="course-header" role="button" tabindex="0">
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
            </div>
        `);

        $header.on('click', () => {
            if (expandedCourses.has(group.courseId)) {
                expandedCourses.delete(group.courseId);
            } else {
                expandedCourses.add(group.courseId);
            }
            $card.toggleClass('is-expanded');
        });

        const $list = $('<div class="course-tests-list"></div>');

        group.tests.forEach((t) => {
            let rightBadgeHtml = '';
            if (t.isCompleted) {
                const p = t.personal;
                const hasScore = p.earned !== null && p.max !== null && p.max > 0;
                if (hasScore) {
                    const pct = Math.round((p.earned / p.max) * 100);
                    const scoreClass = pct >= 60 ? 'is-passed' : 'is-low';
                    rightBadgeHtml = `<span class="test-result-pill ${scoreClass}" title="Ваш результат: ${pct}%">${formatScore(p.earned)} / ${formatScore(p.max)}</span>`;
                } else {
                    rightBadgeHtml = `<span class="test-result-pill is-passed">Пройдено</span>`;
                }
            } else {
                rightBadgeHtml = `<span class="test-open-link">Відкрити ›</span>`;
            }

            const dbSubtext = t.total > 0
                ? `Підказки в базі: ${t.solved} з ${t.total}`
                : 'Ще немає в базі';

            const toggleTitle = !profile.userId
                ? 'Відкрийте Moodle для привʼязки профілю'
                : (t.isCompleted ? 'Позначити як не пройдений' : 'Позначити як пройдений');

            const $row = $(`
                <div class="test-row ${t.isCompleted ? 'is-completed' : 'is-uncompleted'}" role="button" tabindex="0" title="Перейти до тесту в Moodle">
                    <button type="button" class="test-status-btn ${t.isCompleted ? 'is-done' : ''}" title="${toggleTitle}" aria-label="${toggleTitle}"></button>
                    <div class="test-row-body">
                        <div class="test-row-title">${escapeHtml(t.testName)}</div>
                        <div class="test-row-sub">${dbSubtext}</div>
                    </div>
                    <div class="test-row-right">
                        ${rightBadgeHtml}
                    </div>
                </div>
            `);

            $row.find('.test-status-btn').on('click', async (e) => {
                e.stopPropagation();
                if (!profile.userId) return;

                const $btn = $(e.currentTarget).prop('disabled', true);
                try {
                    await toggleManualTestStatus(profile.siteUrl, profile.userId, t.testId);
                    await renderCoursesList();
                } catch (err) {
                    console.warn(err);
                } finally {
                    $btn.prop('disabled', false);
                }
            });

            $row.on('click', () => openTestInMoodle(t.testId));
            $list.append($row);
        });

        $card.append($header, $list);
        $container.append($card);
    }
}

async function openTestInMoodle(testId) {
    const profile = await getResolvedActiveProfile();
    const origin = profile.siteUrl || DEFAULT_MOODLE_ORIGIN;
    const targetUrl = `${origin}/mod/quiz/view.php?id=${encodeURIComponent(testId)}`;

    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (activeTab?.id && activeTab.url && activeTab.url.startsWith(origin)) {
        await chrome.tabs.update(activeTab.id, { url: targetUrl });
    } else {
        await chrome.tabs.create({ url: targetUrl });
    }
    window.close();
}

async function refreshUI(preserveView = false) {
    const config = await getSyncConfig();
    isConnected = Boolean(config?.serverUrl && config?.token);

    const { hintsEnabled = true, showPassedTests = true } = await chrome.storage.local.get({
        hintsEnabled: true,
        showPassedTests: true
    });
    $('#optHintsEnabled').prop('checked', Boolean(hintsEnabled));
    $('#optShowPassedTests').prop('checked', Boolean(showPassedTests));

    activeShortcuts = await getShortcutsConfig();
    renderShortcutButtons();

    const $pill = $('#connPill');
    const $connText = $('#connText');

    if (isConnected) {
        const { quizDatabase = {}, testsStats = {} } = await chrome.storage.local.get([
            'quizDatabase',
            'testsStats'
        ]);
        const profile = await getResolvedActiveProfile();

        $('#statQuestions').text(Object.keys(quizDatabase).length);
        $('#statTests').text(Object.keys(testsStats).length);
        renderProfileCard(profile);

        const host = getHostLabel(config.serverUrl);
        $('#serverUrl').val(config.serverUrl);
        $('#apiToken').val(config.token);

        $pill.addClass('online').attr('title', `Підключено до ${config.serverUrl}`);
        $connText.text(`Онлайн · ${host}`);

        $('#settingsToggleBtn, #disconnectBtn, #hintsSettingCard').show();
        $('#connectBtn').text('Зберегти');
        $('#syncStatus').html(
            `Сервер: <b>${host}</b><br>Остання синхронізація: <b>${formatTime(config.lastSync)}</b>`
        );

        if (!preserveView) {
            switchView('dashboard');
        } else if (currentView === 'courses') {
            renderCoursesList();
        }
    } else {
        $pill.removeClass('online').removeAttr('title');
        $connText.text('Офлайн');

        $('#statQuestions').text('0');
        $('#statTests').text('0');
        $('#settingsToggleBtn, #disconnectBtn, #hintsSettingCard').hide();
        $('#connectBtn').text('Підключити');
        switchView('settings');
    }
}

$(async function () {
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

    $('#openCoursesCard').on('click', function () {
        if (!isConnected) return;
        switchView('courses');
    });

    $('#openCoursesCard').on('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (isConnected) switchView('courses');
        }
    });

    $('#backToDashBtn').on('click', function () {
        switchView('dashboard');
    });

    $('#settingsToggleBtn').on('click', function () {
        if (!isConnected) return;
        switchView(currentView === 'settings' ? 'dashboard' : 'settings');
    });

    $('#courseSearchInput').on('input', function () {
        searchQuery = $(this).val().trim();
        $('#clearSearchBtn').toggle(searchQuery.length > 0);
        renderCoursesList();
    });

    $('#clearSearchBtn').on('click', function () {
        searchQuery = '';
        $('#courseSearchInput').val('').trigger('focus');
        $(this).hide();
        renderCoursesList();
    });

    $('.seg-btn').on('click', function () {
        $('.seg-btn').removeClass('active');
        $(this).addClass('active');
        currentFilter = $(this).data('filter') || 'all';
        renderCoursesList();
    });

    $('#optHintsEnabled').on('change', async function () {
        await chrome.storage.local.set({ hintsEnabled: $(this).is(':checked') });
    });

    $('#optShowPassedTests').on('change', async function () {
        await chrome.storage.local.set({ showPassedTests: $(this).is(':checked') });
    });

    $('.shortcut-btn').on('click', function (e) {
        e.stopPropagation();
        const action = $(this).data('action');
        recordingAction = recordingAction === action ? null : action;
        $('#settingsStatus').hide();
        renderShortcutButtons();
    });

    $('.shortcut-reset-btn').on('click', async function (e) {
        e.stopPropagation();
        const action = $(this).data('action');
        recordingAction = null;
        $('#settingsStatus').hide();
        await saveShortcutsConfig({
            ...activeShortcuts,
            [action]: { ...DEFAULT_SHORTCUTS[action] }
        });
    });

    $(document).on('click', function () {
        if (recordingAction) {
            recordingAction = null;
            renderShortcutButtons();
        }
    });

    $('#toggleTokenVis').on('click', function () {
        const $input = $('#apiToken');
        const isPass = $input.attr('type') === 'password';
        $input.attr('type', isPass ? 'text' : 'password');
    });

    $('#connectBtn').on('click', async function () {
        const url = $('#serverUrl').val().trim();
        const token = $('#apiToken').val().trim();
        const $status = $('#settingsStatus').show();

        if (!url || !token) {
            $status.text('Заповніть адресу сервера та токен.');
            return;
        }

        try {
            const originPattern = `${new URL(url).origin}/*`;
            const granted = await chrome.permissions.request({ origins: [originPattern] });
            if (!granted) {
                $status.text('Не надано дозвіл на зʼєднання із сервером.');
                return;
            }
        } catch {
            $status.text('Некоректна адреса сервера.');
            return;
        }

        const $btn = $(this).prop('disabled', true).text('Підключення...');
        try {
            const ping = await testServerConnection(url, token);
            await saveSyncConfig(url, token);
            await pullFromServer(true);

            const profile = await getResolvedActiveProfile();
            if (profile.userId) {
                await pullProfileFromServer(profile.siteUrl, profile.userId, { force: true }).catch(() => {});
            }

            await refreshUI(true);
            $status.html(
                `Підключено! На сервері: <b>${ping.totalQuestions}</b> питань у <b>${ping.totalTests || 0}</b> тестах.`
            );
            setTimeout(() => {
                $status.hide();
                switchView('dashboard');
            }, 600);
        } catch (err) {
            $status.html(`<span style="color:#dc2626">Помилка: ${err.message}</span>`);
        } finally {
            $btn.prop('disabled', false).text(isConnected ? 'Зберегти' : 'Підключити');
        }
    });

    $('#forceSyncBtn').on('click', async function () {
        const $btn = $(this).prop('disabled', true).text('Оновлення...');
        try {
            const profile = await getResolvedActiveProfile();
            const added = await forceSyncAll(profile);

            await refreshUI(true);
            $('#syncStatus').html(
                `Кеш повністю оновлено з сервера (завантажено записів: <b>${added ?? 0}</b>).`
            );
        } catch (err) {
            $('#syncStatus').html(`<span style="color:#dc2626">Помилка: ${err.message}</span>`);
        } finally {
            $btn.prop('disabled', false).text('Оновити базу з сервера');
        }
    });

    $('#disconnectBtn').on('click', async function () {
        await clearSyncConfig();
        $('#serverUrl').val('');
        $('#apiToken').val('');
        $('#settingsStatus').hide();
        await refreshUI();
    });

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;

        if (changes.hintsEnabled) {
            $('#optHintsEnabled').prop('checked', Boolean(changes.hintsEnabled.newValue));
        }
        if (changes.showPassedTests) {
            $('#optShowPassedTests').prop('checked', Boolean(changes.showPassedTests.newValue));
        }
        if (changes[SHORTCUTS_STORAGE_KEY]) {
            getShortcutsConfig().then((cfg) => {
                activeShortcuts = cfg;
                renderShortcutButtons();
            });
        }
        if (changes[ACTIVE_PROFILE_KEY] || changes[PERSONAL_TESTS_KEY] || changes.quizDatabase || changes.testsStats) {
            refreshUI(true);
        }
    });

    $(document).on('keydown', async function (e) {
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
                await saveShortcutsConfig({
                    ...activeShortcuts,
                    [targetAction]: null
                });
                return;
            }

            const parsed = parseKeyboardEvent(e);
            if (parsed.status === 'pending') {
                const $activeBtn = recordingAction === 'hints' ? $('#shortcutHintsBtn') : $('#shortcutPassedBtn');
                $activeBtn.text(formatModifiersPreview(e));
                return;
            }

            if (parsed.status === 'invalid') {
                $('#settingsStatus').show().html(`<span style="color:var(--oneui-amber)">${parsed.reason}</span>`);
                return;
            }

            const targetAction = recordingAction;
            const otherAction = targetAction === 'hints' ? 'passedTests' : 'hints';
            recordingAction = null;
            $('#settingsStatus').hide();

            const updated = {
                ...activeShortcuts,
                [targetAction]: parsed.shortcut
            };
            if (activeShortcuts[otherAction] && matchesShortcut(e, activeShortcuts[otherAction])) {
                updated[otherAction] = null;
            }

            await saveShortcutsConfig(updated);
            return;
        }

        if (e.repeat || $(e.target).is('input, textarea, select')) return;

        if (matchesShortcut(e, activeShortcuts.hints)) {
            e.preventDefault();
            const { hintsEnabled = true } = await chrome.storage.local.get({ hintsEnabled: true });
            await chrome.storage.local.set({ hintsEnabled: !hintsEnabled });
        } else if (matchesShortcut(e, activeShortcuts.passedTests)) {
            e.preventDefault();
            const { showPassedTests = true } = await chrome.storage.local.get({ showPassedTests: true });
            await chrome.storage.local.set({ showPassedTests: !showPassedTests });
        }
    });
});