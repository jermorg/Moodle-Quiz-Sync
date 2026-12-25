(async function () {
    if (window.__moodleHelperInitialized) return;

    function isMoodlePage() {
        const bodyId = document.body?.id || '';
        if (bodyId.startsWith('page-')) return true;
        if (document.querySelector('meta[name="keywords"][content*="moodle" i]')) return true;
        if (document.querySelector('script[src*="/lib/javascript.php"], link[href*="/theme/styles.php"]')) return true;
        return false;
    }

    if (!isMoodlePage()) return;
    window.__moodleHelperInitialized = true;

    const {
        clean,
        formatScore,
        normalizeForCompare,
        answersMatch,
        findMatchingOption,
        matchPairToRow,
        extractTestId,
        extractMoodleIdentity
    } = await import(chrome.runtime.getURL('shared/utils.js'));

    const {
        getDatabase,
        buildQuestionIndex,
        lookupQuestion,
        addQuestionsToDatabase
    } = await import(chrome.runtime.getURL('database/db.js'));

    const {
        PERSONAL_TESTS_KEY,
        getSyncConfig,
        setActiveMoodleProfile,
        getCachedPersonalTests,
        pullFromServer,
        pullProfileFromServer,
        pushSingleTestResultToServer,
        pushToServer,
        pushMetaToServer
    } = await import(chrome.runtime.getURL('shared/sync.js'));

    const {
        SHORTCUTS_STORAGE_KEY,
        TOUCH_GESTURES_STORAGE_KEY,
        matchesShortcut,
        getShortcutsConfig,
        getTouchGesturesConfig,
        installTouchGestures
    } = await import(chrome.runtime.getURL('shared/shortcuts.js'));

    const {
        readQuestionDom,
        universalMoodleParser,
        extractCourseContext,
        extractCurrentQuizName,
        extractCourseActivities,
        extractPageTestOutcome
    } = await import(chrome.runtime.getURL('parser/parser.js'));

    let highlightRunId = 0;
    let courseBadgesRunId = 0;
    let quizObserver = null;
    let quizObserverTarget = null;
    let currentIdentity = { siteUrl: window.location.origin, userId: null, userName: null };
    let customShortcuts = await getShortcutsConfig();
    let customTouchGestures = await getTouchGesturesConfig();

    async function isServerConfigured() {
        const config = await getSyncConfig();
        return Boolean(config?.serverUrl && config?.token);
    }

    async function getFeatureFlags() {
        const { hintsEnabled = true, showPassedTests = true } = await chrome.storage.local.get({
            hintsEnabled: true,
            showPassedTests: true
        });
        return {
            hintsEnabled: Boolean(hintsEnabled),
            showPassedTests: Boolean(showPassedTests)
        };
    }

    async function syncPageMetadata() {
        if (!(await isServerConfigured())) return;

        const path = window.location.pathname;
        const { courseId, courseName } = extractCourseContext();

        if (path.includes('/mod/quiz/')) {
            const testId = extractTestId();
            const testName = extractCurrentQuizName(courseName);
            if (!testId || (!courseId && !testName)) return;

            const payload = {
                courseId,
                courseName,
                tests: [{ testId: String(testId), testName }]
            };

            const sig = JSON.stringify(payload);
            const cacheKey = `mh_meta_quiz_${testId}`;
            if (sessionStorage.getItem(cacheKey) === sig) return;

            await pushMetaToServer(payload);
            sessionStorage.setItem(cacheKey, sig);
            return;
        }

        const tests = extractCourseActivities().map(({ testId, testName }) => ({
            testId,
            testName
        }));
        if (!courseId && !tests.length) return;

        const payload = { courseId, courseName, tests };
        const sig = JSON.stringify(payload);
        const cacheKey = `mh_meta_course_${courseId || 'unknown'}`;
        if (sessionStorage.getItem(cacheKey) === sig) return;

        await pushMetaToServer(payload);
        sessionStorage.setItem(cacheKey, sig);
    }

    function showToast(text, isError = false) {
        const toast = document.createElement('div');
        toast.className = `moodle-helper-toast ${isError ? 'is-error' : ''}`.trim();
        toast.textContent = text;
        document.body.appendChild(toast);

        requestAnimationFrame(() => toast.classList.add('is-visible'));
        setTimeout(() => {
            toast.classList.remove('is-visible');
            setTimeout(() => toast.remove(), 250);
        }, 3500);
    }

    function clearHighlights() {
        document.querySelectorAll('.moodle-helper-mark').forEach((el) => {
            el.classList.remove('moodle-helper-mark', 'is-correct', 'is-wrong');
        });
        document.querySelectorAll('.moodle-helper-badge, .moodle-helper-header-status, .moodle-helper-text-hint')
            .forEach((el) => el.remove());
        document.querySelectorAll('.moodle-helper-select-correct').forEach((el) => {
            el.classList.remove('moodle-helper-select-correct');
        });
        document.querySelectorAll('[data-mh-orig-title]').forEach((el) => {
            const orig = el.getAttribute('data-mh-orig-title');
            if (orig) el.setAttribute('title', orig);
            else el.removeAttribute('title');
            el.removeAttribute('data-mh-orig-title');
        });
    }

    function markSelectCorrect(selectEl, hintText) {
        if (!selectEl) return;
        selectEl.classList.add('moodle-helper-select-correct');
        if (hintText) {
            if (!selectEl.hasAttribute('data-mh-orig-title')) {
                selectEl.setAttribute('data-mh-orig-title', selectEl.getAttribute('title') || '');
            }
            selectEl.setAttribute('title', hintText);
        }
    }

    function renderTextHint(containerEl, text, isCorrect) {
        if (!containerEl || !text) return;
        const hint = document.createElement('div');
        hint.className = `moodle-helper-text-hint ${isCorrect ? 'is-correct' : 'is-wrong'}`;
        hint.textContent = text;
        containerEl.appendChild(hint);
    }

    function clearCourseTestBadges() {
        document.querySelectorAll('.moodle-helper-test-badge, .moodle-helper-personal-badge')
            .forEach((el) => el.remove());
        document.querySelectorAll('.moodle-helper-test-card').forEach((el) => {
            el.classList.remove('moodle-helper-test-card', 'is-solved', 'is-partial');
        });
    }

    function paintRow(rowEl, rowStateClass, badgeStateClass, labelText) {
        rowEl.classList.add('moodle-helper-mark', rowStateClass);

        const badge = document.createElement('span');
        badge.className = `moodle-helper-badge ${badgeStateClass}`;
        badge.textContent = labelText;

        const target = rowEl.querySelector('.d-flex') || rowEl;
        target.appendChild(badge);
    }

    function renderHeaderStatus(blockEl, hasCorrect, isDeduced, wrongCount, totalOptions) {
        const infoBox = blockEl.querySelector('.info');
        if (!infoBox) return;

        let statusText;
        if (hasCorrect) {
            statusText = isDeduced ? 'База: вирахувано' : 'База: є відповідь';
        } else if (totalOptions > 0) {
            statusText = `База: виключено ${Math.min(wrongCount, totalOptions)} з ${totalOptions}`;
        } else {
            statusText = `База: є спроби (${wrongCount})`;
        }

        const statusEl = document.createElement('div');
        statusEl.className = `moodle-helper-header-status ${hasCorrect ? 'has-correct' : 'is-partial'}`;
        statusEl.textContent = statusText;
        infoBox.appendChild(statusEl);
    }

    function reconnectQuizObserver() {
        if (quizObserver && quizObserverTarget) {
            quizObserver.observe(quizObserverTarget, { childList: true, subtree: true });
        }
    }

    function withObserverPaused(fn) {
        if (quizObserver) quizObserver.disconnect();
        try {
            return fn();
        } finally {
            reconnectQuizObserver();
        }
    }

    function isHelperOnlyMutation(mutations) {
        const isHelperNode = (node) => {
            if (!node || node.nodeType !== 1) return false;
            const cls = node.className?.toString?.() || '';
            return (
                cls.includes('moodle-helper-') ||
                Boolean(node.closest?.('.moodle-helper-badge, .moodle-helper-text-hint, .moodle-helper-header-status, .moodle-helper-toast'))
            );
        };

        return mutations.every((m) => {
            if (m.type !== 'childList') return true;
            const nodes = [...m.addedNodes, ...m.removedNodes];
            return nodes.length > 0 && nodes.every(isHelperNode);
        });
    }

    async function highlightCourseTests() {
        const path = window.location.pathname;
        if (path.includes('/mod/quiz/attempt.php') || path.includes('/mod/quiz/review.php')) {
            return;
        }

        const currentRunId = ++courseBadgesRunId;

        if (!(await isServerConfigured())) {
            clearCourseTestBadges();
            return;
        }

        const { hintsEnabled, showPassedTests } = await getFeatureFlags();
        if (currentRunId !== courseBadgesRunId) return;

        if (!hintsEnabled && !showPassedTests) {
            clearCourseTestBadges();
            return;
        }

        const storage = await chrome.storage.local.get(['testsStats']);
        const personalTests = (showPassedTests && currentIdentity.userId)
            ? await getCachedPersonalTests(currentIdentity.siteUrl, currentIdentity.userId)
            : {};

        if (currentRunId !== courseBadgesRunId) return;

        clearCourseTestBadges();

        const testsStats = hintsEnabled ? (storage.testsStats || {}) : {};

        for (const { testId, instanceNameEl, activityNameEl, cardEl } of extractCourseActivities()) {
            const appendBadge = (badgeEl) => {
                if (instanceNameEl) instanceNameEl.after(badgeEl);
                else if (activityNameEl) activityNameEl.appendChild(badgeEl);
            };

            if (showPassedTests && personalTests[testId]) {
                const pInfo = personalTests[testId];
                const hasScore = pInfo.earned !== null && pInfo.max !== null;
                const label = hasScore
                    ? `✓ ${formatScore(pInfo.earned)}/${formatScore(pInfo.max)}`
                    : '✓ Пройдено';

                const personalBadge = document.createElement('span');
                personalBadge.className = 'moodle-helper-personal-badge';
                personalBadge.title = hasScore
                    ? `Ваш найкращий результат: ${formatScore(pInfo.earned)} з ${formatScore(pInfo.max)}`
                    : 'Ви вже проходили цей тест';
                personalBadge.textContent = label;
                appendBadge(personalBadge);
            }

            if (hintsEnabled && testsStats[testId] && testsStats[testId].total > 0) {
                const stats = testsStats[testId];
                const hasSolved = stats.solved > 0;
                const stateClass = hasSolved ? 'is-solved' : 'is-partial';

                if (cardEl) {
                    cardEl.classList.add('moodle-helper-test-card', stateClass);
                }

                const badge = document.createElement('span');
                badge.className = `moodle-helper-test-badge ${stateClass}`;
                badge.textContent = hasSolved
                    ? `${stats.solved} / ${stats.total} правильних`
                    : `${stats.total} у базі • без ✓`;
                appendBadge(badge);
            }
        }
    }

    async function runBackgroundHighlight() {
        const currentRunId = ++highlightRunId;

        if (!(await isServerConfigured())) {
            withObserverPaused(clearHighlights);
            return;
        }

        const { hintsEnabled } = await getFeatureFlags();
        if (currentRunId !== highlightRunId) return;

        if (!hintsEnabled) {
            withObserverPaused(clearHighlights);
            return;
        }

        const blocks = Array.from(document.querySelectorAll('.que'));
        if (!blocks.length) {
            withObserverPaused(clearHighlights);
            return;
        }

        const db = await getDatabase();
        if (currentRunId !== highlightRunId) return;

        const dbIndex = buildQuestionIndex(db);

        withObserverPaused(() => {
            clearHighlights();
            if (!Object.keys(db).length) return;

            for (const blockEl of blocks) {
                const q = readQuestionDom(blockEl);
                if (!q) continue;

                const {
                    qid,
                    qType: detectedType,
                    questionText,
                    qMedia,
                    answers: currentOptions,
                    rowItems,
                    gapSlots,
                    matchRows,
                    isSingleChoice,
                    fingerprint
                } = q;

                const entry = lookupQuestion(
                    db,
                    qid,
                    fingerprint,
                    { questionText, qMedia, currentOptions, qType: detectedType },
                    dbIndex
                );
                if (!entry) continue;

                const effectiveType = detectedType !== 'unknown'
                    ? detectedType
                    : (entry.type || 'unknown');

                const wrongList = Array.isArray(entry.wrong_answers)
                    ? entry.wrong_answers.filter(Boolean)
                    : [];
                let deducedCorrects = Array.isArray(entry.correct_answers)
                    ? entry.correct_answers.filter(Boolean)
                    : [];
                let isDeduced = false;

                // Виключення працює виключно для single-choice (radio / truefalse)
                if (isSingleChoice && rowItems.length > 1 && !deducedCorrects.length && wrongList.length > 0) {
                    const remaining = rowItems.filter(
                        (r) => !wrongList.some((w) => answersMatch(w, r.optionText, { qType: effectiveType }))
                    );
                    const matchedWrongCount = rowItems.length - remaining.length;
                    const uniqueRemaining = new Set(
                        remaining.map((r) => normalizeForCompare(r.optionText))
                    );

                    if (matchedWrongCount > 0 && remaining.length > 0 && uniqueRemaining.size === 1) {
                        deducedCorrects = [remaining[0].optionText];
                        isDeduced = true;
                    }
                }

                if (!deducedCorrects.length && !wrongList.length) continue;

                // 1. gapselect
                if (detectedType === 'gapselect') {
                    renderHeaderStatus(blockEl, deducedCorrects.length > 0, false, wrongList.length, 0);

                    if (deducedCorrects.length) {
                        for (const slot of gapSlots) {
                            const prefix = `[${slot.slotNum}] `;
                            const matchEntry = deducedCorrects.find((c) => c.startsWith(prefix));
                            if (matchEntry) {
                                const expectedVal = clean(matchEntry.slice(prefix.length));
                                const matchedOpt = findMatchingOption(expectedVal, slot.options);
                                markSelectCorrect(
                                    slot.selectEl,
                                    `Правильно: ${matchedOpt || expectedVal}`
                                );
                            }
                        }
                    }

                    const targetContainer = blockEl.querySelector('.formulation') || blockEl.querySelector('.qtext');
                    const isStructured = deducedCorrects.some((c) => /^\[\d+\]\s+/.test(c));
                    const hintText = deducedCorrects.length
                        ? `${isStructured ? 'Правильні пропуски' : 'Правильна відповідь'}: ${deducedCorrects.join(' | ')}`
                        : `Неправильні спроби: ${wrongList.join(' | ')}`;

                    renderTextHint(targetContainer, hintText, deducedCorrects.length > 0);
                    continue;
                }

                // 2. match
                if (detectedType === 'match') {
                    renderHeaderStatus(blockEl, deducedCorrects.length > 0, false, wrongList.length, 0);

                    const rowLabels = matchRows.map((r) => r.rowLabel);
                    const rowByLabel = new Map(matchRows.map((r) => [r.rowLabel, r]));

                    if (deducedCorrects.length) {
                        for (const pairStr of deducedCorrects) {
                            const parsed = matchPairToRow(pairStr, rowLabels);
                            if (!parsed) continue;
                            const rowInfo = rowByLabel.get(parsed.rowLabel);
                            if (!rowInfo) continue;

                            const matchedOpt = findMatchingOption(parsed.answerText, rowInfo.options);
                            markSelectCorrect(
                                rowInfo.selectEl,
                                `Правильно: ${matchedOpt || parsed.answerText}`
                            );
                        }
                    }

                    const targetContainer = blockEl.querySelector('.answer') || blockEl.querySelector('.formulation');
                    const hintText = deducedCorrects.length
                        ? `Правильні відповідності: ${deducedCorrects.join(' | ')}`
                        : `Неправильні спроби: ${wrongList.join(' | ')}`;

                    renderTextHint(targetContainer, hintText, deducedCorrects.length > 0);
                    continue;
                }

                // 3. multichoice, truefalse та інші варіантні питання
                if (rowItems.length > 0) {
                    const rowOptions = rowItems.map((r) => r.optionText);
                    const correctRowSet = new Set();
                    const wrongRowSet = new Set();
                    const unmatchedCorrects = [];
                    const unmatchedWrongs = [];

                    for (const c of deducedCorrects) {
                        const matchedOpt = findMatchingOption(c, rowOptions, { qType: effectiveType });
                        if (matchedOpt) {
                            correctRowSet.add(normalizeForCompare(matchedOpt));
                        } else {
                            unmatchedCorrects.push(c);
                        }
                    }

                    for (const w of wrongList) {
                        const matchedOpt = findMatchingOption(w, rowOptions, { qType: effectiveType });
                        if (matchedOpt) {
                            const normOpt = normalizeForCompare(matchedOpt);
                            if (!correctRowSet.has(normOpt)) {
                                wrongRowSet.add(normOpt);
                            }
                        } else {
                            unmatchedWrongs.push(w);
                        }
                    }

                    let matchedWrongRowCount = 0;
                    let matchedAnyRow = false;

                    for (const { rowEl, optionText } of rowItems) {
                        const normOpt = normalizeForCompare(optionText);
                        if (correctRowSet.has(normOpt)) {
                            matchedAnyRow = true;
                            paintRow(
                                rowEl,
                                'is-correct',
                                isDeduced ? 'is-deduced' : 'is-correct',
                                isDeduced ? '✓ Виключенням' : '✓ Правильно'
                            );
                        } else if (wrongRowSet.has(normOpt)) {
                            matchedAnyRow = true;
                            matchedWrongRowCount++;
                            paintRow(rowEl, 'is-wrong', 'is-wrong', '✕ Неправильно');
                        }
                    }

                    renderHeaderStatus(
                        blockEl,
                        deducedCorrects.length > 0,
                        isDeduced,
                        matchedWrongRowCount || wrongList.length,
                        matchedWrongRowCount ? currentOptions.length : 0
                    );

                    const answerBlock = blockEl.querySelector('.answer') || blockEl.querySelector('.formulation');

                    if (unmatchedCorrects.length > 0) {
                        renderTextHint(
                            answerBlock,
                            `${matchedAnyRow ? 'Інші правильні відповіді' : 'Правильна відповідь'}: ${unmatchedCorrects.join(' | ')}`,
                            true
                        );
                    } else if (!matchedAnyRow && unmatchedWrongs.length > 0) {
                        renderTextHint(
                            answerBlock,
                            `Неправильні спроби: ${unmatchedWrongs.join(' | ')}`,
                            false
                        );
                    }

                    continue;
                }

                // 4. ddwtos, shortanswer, numerical, unknown без radio/checkbox
                renderHeaderStatus(blockEl, deducedCorrects.length > 0, false, wrongList.length, 0);
                const answerBlock = blockEl.querySelector('.answer') || blockEl.querySelector('.formulation');

                if (answerBlock) {
                    const hintText = deducedCorrects.length
                        ? `Правильна відповідь: ${deducedCorrects.join(' | ')}`
                        : `Неправильні спроби: ${wrongList.join(' | ')}`;
                    renderTextHint(answerBlock, hintText, deducedCorrects.length > 0);
                }
            }
        });
    }

    async function toggleStorageFlag(key) {
        const current = await chrome.storage.local.get({ [key]: true });
        await chrome.storage.local.set({ [key]: !current[key] });
    }

    document.addEventListener('keydown', async (e) => {
        if (e.repeat) return;

        const target = e.target;
        if (target && (target.matches('input, textarea, select') || target.isContentEditable)) {
            return;
        }

        if (matchesShortcut(e, customShortcuts.hints)) {
            e.preventDefault();
            await toggleStorageFlag('hintsEnabled');
        } else if (matchesShortcut(e, customShortcuts.passedTests)) {
            e.preventDefault();
            await toggleStorageFlag('showPassedTests');
        }
    });

    const touchActionStorageKeys = {
        hints: 'hintsEnabled',
        passedTests: 'showPassedTests'
    };

    installTouchGestures({
        getConfig: () => customTouchGestures,
        onAction: (action) => {
            const storageKey = touchActionStorageKeys[action];
            return storageKey ? toggleStorageFlag(storageKey) : undefined;
        }
    });

    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            runBackgroundHighlight();
            highlightCourseTests();
        }
    });

    window.addEventListener('pageshow', (e) => {
        if (e.persisted) {
            runBackgroundHighlight();
            highlightCourseTests();
        }
    });

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;

        if (changes[SHORTCUTS_STORAGE_KEY]) {
            getShortcutsConfig().then((cfg) => {
                customShortcuts = cfg;
            });
        }

        if (changes[TOUCH_GESTURES_STORAGE_KEY]) {
            getTouchGesturesConfig().then((cfg) => {
                customTouchGestures = cfg;
            });
        }

        if (changes.hintsEnabled || changes.showPassedTests) {
            if (changes.hintsEnabled && !changes.hintsEnabled.newValue) {
                clearHighlights();
            }
            if (changes.showPassedTests && !changes.showPassedTests.newValue) {
                clearCourseTestBadges();
            }
            runBackgroundHighlight();
            highlightCourseTests();
            return;
        }

        if (changes.syncConfig) {
            runBackgroundHighlight();
            highlightCourseTests();
            return;
        }

        if (changes.quizDatabase) {
            runBackgroundHighlight();
        }
        if (changes.testsStats || changes[PERSONAL_TESTS_KEY]) {
            highlightCourseTests();
        }
    });

    async function init() {
        const path = window.location.pathname;
        currentIdentity = extractMoodleIdentity();

        await chrome.storage.local.set({ moodleOrigin: currentIdentity.siteUrl });
        if (currentIdentity.userId) {
            await setActiveMoodleProfile(currentIdentity);
        }

        if (!(await isServerConfigured())) {
            clearHighlights();
            clearCourseTestBadges();
            return;
        }

        const pageOutcome = extractPageTestOutcome();

        if (!path.includes('/mod/quiz/review.php')) {
            await syncPageMetadata().catch((e) => console.warn('Meta sync error:', e));
        }

        await highlightCourseTests();

        const regionMain = document.querySelector('#region-main');
        if (regionMain && !path.includes('/mod/quiz/')) {
            let timer = null;
            new MutationObserver(() => {
                clearTimeout(timer);
                timer = setTimeout(async () => {
                    await syncPageMetadata().catch(() => {});
                    await highlightCourseTests();
                }, 220);
            }).observe(regionMain, { childList: true, subtree: true });
        }

        let profileSyncedThisLoad = false;

        if (path.includes('/mod/quiz/review.php')) {
            try {
                const scraped = universalMoodleParser();
                if (scraped.length > 0) {
                    await addQuestionsToDatabase(scraped);
                    const { courseId, courseName } = extractCourseContext();
                    const testId = extractTestId();
                    const testName = extractCurrentQuizName(courseName);

                    const res = await pushToServer(scraped, {
                        testId,
                        testName,
                        courseId,
                        courseName,
                        siteUrl: currentIdentity.siteUrl,
                        userId: currentIdentity.userId,
                        personalResult: pageOutcome?.scoreObj
                            ? { earned: pageOutcome.scoreObj.earned, max: pageOutcome.scoreObj.max, updatedAt: Date.now() }
                            : null
                    });
                    if (res) {
                        profileSyncedThisLoad = Boolean(currentIdentity.userId && res.completedTests);
                        showToast(`Синхронізовано ${res.merged} питань (всього на сервері: ${res.total})`);
                    }
                } else {
                    await syncPageMetadata().catch(() => {});
                }
            } catch (e) {
                console.warn('Auto-scrape/push error:', e);
                showToast(`Помилка автосинхронізації: ${e.message}`, true);
            }
        }

        if (currentIdentity.userId && pageOutcome?.isCompleted && !profileSyncedThisLoad) {
            await pushSingleTestResultToServer(
                currentIdentity.siteUrl,
                currentIdentity.userId,
                pageOutcome.testId,
                pageOutcome.scoreObj
            ).then(() => {
                profileSyncedThisLoad = true;
            }).catch((e) => console.warn('Profile result push error:', e));
        }

        await pullFromServer().catch((e) => console.warn('Sync pull error:', e));

        if (currentIdentity.userId && !profileSyncedThisLoad) {
            await pullProfileFromServer(currentIdentity.siteUrl, currentIdentity.userId)
                .catch((e) => console.warn('Profile pull error:', e));
        }

        await runBackgroundHighlight();
        await highlightCourseTests();

        if (regionMain && path.includes('/mod/quiz/')) {
            let quizTimer = null;
            quizObserverTarget = regionMain;
            quizObserver = new MutationObserver((mutations) => {
                if (isHelperOnlyMutation(mutations)) return;
                clearTimeout(quizTimer);
                quizTimer = setTimeout(() => {
                    runBackgroundHighlight();
                }, 300);
            });
            reconnectQuizObserver();
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
