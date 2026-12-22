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
        normalizeForCompare,
        answersMatch,
        findMatchingOption,
        matchPairToRow,
        buildQuestionFingerprint,
        extractTestId,
        extractQuestionId,
        extractQuestionTextAndMedia,
        extractOptionData,
        extractCleanText,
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
        matchesShortcut,
        getShortcutsConfig
    } = await import(chrome.runtime.getURL('shared/shortcuts.js'));

    const { universalMoodleParser } = await import(
        chrome.runtime.getURL('parser/parser.js')
    );

    const $ = window.jQuery;
    const KNOWN_TYPES = [
        'multichoice',
        'truefalse',
        'shortanswer',
        'numerical',
        'match',
        'gapselect',
        'ddwtos'
    ];

    let highlightRunId = 0;
    let courseBadgesRunId = 0;
    let quizObserver = null;
    let quizObserverTarget = null;
    let currentIdentity = { siteUrl: window.location.origin, userId: null, userName: null };
    let customShortcuts = await getShortcutsConfig();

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

    function extractCourseContext() {
        const path = window.location.pathname;
        let courseId = null;
        let courseName = '';

        if (path.includes('/course/view.php')) {
            courseId = new URLSearchParams(window.location.search).get('id');
            courseName = clean(
                $('#page-header .page-header-headings h1, #page-header h1').first().text()
            );
        }

        if (!courseId) {
            const bodyMatch = document.body.className.match(/\bcourse-(\d+)\b/);
            if (bodyMatch && bodyMatch[1] !== '1') {
                courseId = bodyMatch[1];
            }
        }

        const $courseCrumb = $('.breadcrumb a[href*="/course/view.php"]').first();
        if ($courseCrumb.length) {
            if (!courseId) {
                try {
                    const crumbUrl = new URL($courseCrumb.attr('href'), window.location.origin);
                    courseId = crumbUrl.searchParams.get('id');
                } catch {}
            }
            if (!courseName) {
                courseName = clean($courseCrumb.attr('title') || $courseCrumb.text());
            }
        }

        if (!courseName && path.includes('/course/view.php')) {
            courseName = clean(document.title.replace(/^Курс:\s*/i, '').split('|')[0]);
        }

        return {
            courseId: courseId ? String(courseId) : null,
            courseName: courseName || null
        };
    }

    function extractCurrentQuizName(courseName = null) {
        const path = window.location.pathname;

        const $quizCrumb = $('.breadcrumb a[href*="/mod/quiz/view.php"]').first();
        if ($quizCrumb.length) {
            const crumbName = clean($quizCrumb.attr('title') || $quizCrumb.text());
            if (crumbName && crumbName !== courseName) return crumbName;
        }

        if (path.includes('/mod/quiz/view.php')) {
            const $lastCrumb = $('.breadcrumb li.breadcrumb-item').last().clone();
            $lastCrumb.find('.accesshide').remove();
            const lastCrumbText = clean($lastCrumb.text());
            if (lastCrumbText && lastCrumbText !== courseName) {
                return lastCrumbText;
            }

            const pageHeading = clean(
                $('#page-header .page-header-headings h1, #page-header h1').first().text()
            );
            if (pageHeading && pageHeading !== courseName) {
                return pageHeading;
            }
        }

        return null;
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

        const testsMap = new Map();
        $('ul[data-for="cmlist"] li.activity.modtype_quiz, li.activity.quiz').each((_, liEl) => {
            const $li = $(liEl);
            const testId = String(
                $li.attr('data-id') ||
                ($li.attr('id') || '').replace('module-', '') ||
                ''
            ).trim();
            if (!testId) return;

            const $nameClone = $li.find('.activityname .instancename').first().clone();
            $nameClone.find('.accesshide, .moodle-helper-test-badge, .moodle-helper-personal-badge').remove();
            const testName = clean($nameClone.text());

            testsMap.set(testId, {
                testId,
                testName: testName || null
            });
        });

        const tests = Array.from(testsMap.values());
        if (!courseId && !tests.length) return;

        const payload = { courseId, courseName, tests };
        const sig = JSON.stringify(payload);
        const cacheKey = `mh_meta_course_${courseId || 'unknown'}`;
        if (sessionStorage.getItem(cacheKey) === sig) return;

        await pushMetaToServer(payload);
        sessionStorage.setItem(cacheKey, sig);
    }

    function formatScore(num) {
        if (num === null || num === undefined || Number.isNaN(num)) return '';
        return Number.isInteger(num) ? String(num) : num.toFixed(2).replace(/\.?0+$/, '');
    }

    function parseScorePair(text) {
        const cleaned = clean(text);
        const match = cleaned.match(/([\d,.]+)\s*(?:з|із|из|\/|out of|of)\s*([\d,.]+)/i);
        if (!match) return null;

        const earned = parseFloat(match[1].replace(',', '.'));
        const max = parseFloat(match[2].replace(',', '.'));
        if (Number.isNaN(earned) || Number.isNaN(max) || max <= 0) return null;

        return { earned, max };
    }

    function extractPageTestOutcome() {
        const path = window.location.pathname;
        const testId = extractTestId();
        if (!testId) return null;

        if (path.includes('/mod/quiz/review.php')) {
            let foundScore = null;

            $('table.quizreviewsummary tr').each((_, tr) => {
                const label = clean($(tr).find('th').text()).toLowerCase();
                if (label.includes('оцінка') || label.includes('бали') || label.includes('grade') || label.includes('mark')) {
                    const parsed = parseScorePair($(tr).find('td').text());
                    if (parsed) {
                        foundScore = parsed;
                        return false;
                    }
                }
            });

            return { testId, isCompleted: true, scoreObj: foundScore };
        }

        if (path.includes('/mod/quiz/view.php')) {
            let bestScore = null;

            const feedbackText = clean($('#feedback').text());
            const feedbackScore = parseScorePair(feedbackText);
            if (feedbackScore) {
                bestScore = feedbackScore;
            }

            if (!bestScore) {
                $('table.quizattemptsummary tbody tr').each((_, tr) => {
                    const rowText = clean($(tr).text());
                    const parsed = parseScorePair(rowText);
                    if (parsed && (!bestScore || parsed.earned > bestScore.earned)) {
                        bestScore = parsed;
                    }
                });
            }

            const hasAttempts = Boolean(bestScore) || $('table.quizattemptsummary tbody tr').length > 0;
            if (hasAttempts) {
                return { testId, isCompleted: true, scoreObj: bestScore };
            }
        }

        return null;
    }

    function showToast(text, isError = false) {
        const $toast = $('<div>')
            .addClass(`moodle-helper-toast ${isError ? 'is-error' : ''}`)
            .text(text)
            .appendTo('body');

        requestAnimationFrame(() => $toast.addClass('is-visible'));
        setTimeout(() => {
            $toast.removeClass('is-visible');
            setTimeout(() => $toast.remove(), 250);
        }, 3500);
    }

    function clearHighlights() {
        $('.moodle-helper-mark').removeClass('moodle-helper-mark is-correct is-wrong');
        $('.moodle-helper-badge, .moodle-helper-header-status, .moodle-helper-text-hint').remove();
        $('.moodle-helper-select-correct').removeClass('moodle-helper-select-correct');
        $('[data-mh-orig-title]').each((_, el) => {
            const orig = el.getAttribute('data-mh-orig-title');
            if (orig) {
                el.setAttribute('title', orig);
            } else {
                el.removeAttribute('title');
            }
            el.removeAttribute('data-mh-orig-title');
        });
    }

    function markSelectCorrect($select, hintText) {
        const el = $select[0];
        if (!el) return;
        $select.addClass('moodle-helper-select-correct');
        if (hintText) {
            if (!el.hasAttribute('data-mh-orig-title')) {
                el.setAttribute('data-mh-orig-title', el.getAttribute('title') || '');
            }
            el.setAttribute('title', hintText);
        }
    }

    function renderTextHint($container, text, isCorrect) {
        if (!$container.length || !text) return;
        $('<div>')
            .addClass(`moodle-helper-text-hint ${isCorrect ? 'is-correct' : 'is-wrong'}`)
            .text(text)
            .appendTo($container);
    }

    function clearCourseTestBadges() {
        $('.moodle-helper-test-badge, .moodle-helper-personal-badge').remove();
        $('.moodle-helper-test-card').removeClass('moodle-helper-test-card is-solved is-partial');
    }

    function paintRow($row, rowStateClass, badgeStateClass, labelText) {
        $row.addClass(`moodle-helper-mark ${rowStateClass}`);

        const $badge = $('<span>')
            .addClass(`moodle-helper-badge ${badgeStateClass}`)
            .text(labelText);

        const $target = $row.find('.d-flex').length ? $row.find('.d-flex').first() : $row;
        $target.append($badge);
    }

    function renderHeaderStatus($block, hasCorrect, isDeduced, wrongCount, totalOptions) {
        const $infoBox = $block.find('.info');
        if (!$infoBox.length) return;

        let statusText;
        if (hasCorrect) {
            statusText = isDeduced ? 'База: вирахувано' : 'База: є відповідь';
        } else if (totalOptions > 0) {
            statusText = `База: виключено ${Math.min(wrongCount, totalOptions)} з ${totalOptions}`;
        } else {
            statusText = `База: є спроби (${wrongCount})`;
        }

        $('<div>')
            .addClass(`moodle-helper-header-status ${hasCorrect ? 'has-correct' : 'is-partial'}`)
            .text(statusText)
            .appendTo($infoBox);
    }

    function reconnectQuizObserver() {
        if (quizObserver && quizObserverTarget) {
            quizObserver.observe(quizObserverTarget, { childList: true, subtree: true });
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

        $('ul[data-for="cmlist"] li.activity.modtype_quiz, li.activity.quiz').each((_, liEl) => {
            const $li = $(liEl);
            const testId = String(
                $li.attr('data-id') ||
                ($li.attr('id') || '').replace('module-', '') ||
                ''
            );
            if (!testId) return;

            const $instanceName = $li.find('.activityname .instancename').first();
            const $anchor = $instanceName.length ? $instanceName : $li.find('.activityname').first();

            if (showPassedTests && personalTests[testId]) {
                const pInfo = personalTests[testId];
                const hasScore = pInfo.earned !== null && pInfo.max !== null;
                const label = hasScore
                    ? `✓ ${formatScore(pInfo.earned)}/${formatScore(pInfo.max)}`
                    : '✓ Пройдено';

                const $personalBadge = $('<span>')
                    .addClass('moodle-helper-personal-badge')
                    .attr('title', hasScore ? `Ваш найкращий результат: ${formatScore(pInfo.earned)} з ${formatScore(pInfo.max)}` : 'Ви вже проходили цей тест')
                    .text(label);

                if ($instanceName.length) {
                    $instanceName.after($personalBadge);
                } else {
                    $anchor.append($personalBadge);
                }
            }

            if (hintsEnabled && testsStats[testId] && testsStats[testId].total > 0) {
                const stats = testsStats[testId];
                const hasSolved = stats.solved > 0;
                const stateClass = hasSolved ? 'is-solved' : 'is-partial';
                const badgeText = hasSolved
                    ? `${stats.solved} / ${stats.total} правильних`
                    : `${stats.total} у базі • без ✓`;

                const $card = $li.find('.activity-item[data-region="activity-card"]').first();
                if ($card.length) {
                    $card.addClass(`moodle-helper-test-card ${stateClass}`);
                }

                const $badge = $('<span>')
                    .addClass(`moodle-helper-test-badge ${stateClass}`)
                    .text(badgeText);

                if ($instanceName.length) {
                    $instanceName.after($badge);
                } else {
                    $anchor.append($badge);
                }
            }
        });
    }

    async function runBackgroundHighlight() {
        const currentRunId = ++highlightRunId;

        if (!(await isServerConfigured())) {
            if (quizObserver) quizObserver.disconnect();
            try {
                clearHighlights();
            } finally {
                reconnectQuizObserver();
            }
            return;
        }

        const { hintsEnabled } = await getFeatureFlags();
        if (currentRunId !== highlightRunId) return;

        if (!hintsEnabled) {
            if (quizObserver) quizObserver.disconnect();
            try {
                clearHighlights();
            } finally {
                reconnectQuizObserver();
            }
            return;
        }

        const blocks = $('.que').get();
        if (!blocks.length) {
            if (quizObserver) quizObserver.disconnect();
            try {
                clearHighlights();
            } finally {
                reconnectQuizObserver();
            }
            return;
        }

        const db = await getDatabase();
        if (currentRunId !== highlightRunId) return;

        const dbIndex = buildQuestionIndex(db);

        if (quizObserver) quizObserver.disconnect();
        try {
            clearHighlights();
            if (!Object.keys(db).length) return;

            for (const blockEl of blocks) {
                const $block = $(blockEl);
                if ($block.hasClass('informationitem')) continue;

                const detectedType = KNOWN_TYPES.find((t) => $block.hasClass(t)) || 'unknown';
                const qid = extractQuestionId($block);
                const { questionText, qMedia } = extractQuestionTextAndMedia($block, detectedType);

                if (!questionText && !qMedia.length) continue;

                const rowItems = [];
                const currentOptions = [];
                const gapSelects = [];
                const matchRows = [];

                if (detectedType === 'gapselect') {
                    $block.find('.qtext select').each((idx, selEl) => {
                        const $sel = $(selEl);
                        const slotNum = idx + 1;
                        const slotOpts = [];
                        $sel.find('option').each((_, optEl) => {
                            const val = $(optEl).attr('value');
                            const txt = clean($(optEl).text());
                            if (val && val !== '0' && txt) {
                                slotOpts.push(txt);
                                currentOptions.push(`[${slotNum}] ${txt}`);
                            }
                        });
                        gapSelects.push({ slotNum, $select: $sel, options: slotOpts });
                    });
                } else if (detectedType === 'match') {
                    $block.find('.answer tr').each((_, trEl) => {
                        const $tr = $(trEl);
                        const $sel = $tr.find('select').first();
                        if (!$sel.length) return;
                        const rowLabel = extractCleanText($tr.find('td.text').first());
                        if (!rowLabel) return;

                        const opts = [];
                        $sel.find('option').each((_, optEl) => {
                            const val = $(optEl).attr('value');
                            const txt = clean($(optEl).text());
                            if (val && val !== '0' && txt) {
                                opts.push(txt);
                            }
                        });

                        currentOptions.push(rowLabel);
                        matchRows.push({ rowLabel, $select: $sel, options: opts });
                    });
                } else if (detectedType !== 'ddwtos') {
                    $block.find('.answer > div, .answer tr').each((_, rowEl) => {
                        const opt = extractOptionData(rowEl);
                        if (!opt || !opt.fullOption) return;

                        rowItems.push({
                            $row: $(rowEl),
                            optionText: opt.fullOption,
                            inputType: opt.inputType
                        });
                        currentOptions.push(opt.fullOption);
                    });
                }

                const fingerprint = buildQuestionFingerprint(questionText, qMedia, currentOptions);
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
                const isSingleChoice =
                    detectedType !== 'gapselect' &&
                    detectedType !== 'match' &&
                    detectedType !== 'ddwtos' &&
                    rowItems.length > 1 &&
                    rowItems.every((r) => r.inputType === 'radio');

                if (isSingleChoice && !deducedCorrects.length && wrongList.length > 0) {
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
                    renderHeaderStatus($block, deducedCorrects.length > 0, false, wrongList.length, 0);

                    if (deducedCorrects.length) {
                        for (const slot of gapSelects) {
                            const prefix = `[${slot.slotNum}] `;
                            const matchEntry = deducedCorrects.find((c) => c.startsWith(prefix));
                            if (matchEntry) {
                                const expectedVal = clean(matchEntry.slice(prefix.length));
                                const matchedOpt = findMatchingOption(expectedVal, slot.options);
                                markSelectCorrect(
                                    slot.$select,
                                    `Правильно: ${matchedOpt || expectedVal}`
                                );
                            }
                        }
                    }

                    const $targetContainer = $block.find('.formulation').length
                        ? $block.find('.formulation')
                        : $block.find('.qtext');
                    const isStructured = deducedCorrects.some((c) => /^\[\d+\]\s+/.test(c));
                    const hintText = deducedCorrects.length
                        ? `${isStructured ? 'Правильні пропуски' : 'Правильна відповідь'}: ${deducedCorrects.join(' | ')}`
                        : `Неправильні спроби: ${wrongList.join(' | ')}`;

                    renderTextHint($targetContainer, hintText, deducedCorrects.length > 0);
                    continue;
                }

                // 2. match
                if (detectedType === 'match') {
                    renderHeaderStatus($block, deducedCorrects.length > 0, false, wrongList.length, 0);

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
                                rowInfo.$select,
                                `Правильно: ${matchedOpt || parsed.answerText}`
                            );
                        }
                    }

                    const $targetContainer = $block.find('.answer').length
                        ? $block.find('.answer')
                        : $block.find('.formulation');
                    const hintText = deducedCorrects.length
                        ? `Правильні відповідності: ${deducedCorrects.join(' | ')}`
                        : `Неправильні спроби: ${wrongList.join(' | ')}`;

                    renderTextHint($targetContainer, hintText, deducedCorrects.length > 0);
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

                    for (const { $row, optionText } of rowItems) {
                        const normOpt = normalizeForCompare(optionText);
                        if (correctRowSet.has(normOpt)) {
                            matchedAnyRow = true;
                            paintRow(
                                $row,
                                'is-correct',
                                isDeduced ? 'is-deduced' : 'is-correct',
                                isDeduced ? '✓ Виключенням' : '✓ Правильно'
                            );
                        } else if (wrongRowSet.has(normOpt)) {
                            matchedAnyRow = true;
                            matchedWrongRowCount++;
                            paintRow($row, 'is-wrong', 'is-wrong', '✕ Неправильно');
                        }
                    }

                    renderHeaderStatus(
                        $block,
                        deducedCorrects.length > 0,
                        isDeduced,
                        matchedWrongRowCount || wrongList.length,
                        matchedWrongRowCount ? currentOptions.length : 0
                    );

                    // Якщо відповіді не зійшлися з жодним рядком (або зійшлися не всі), показуємо текстом
                    const $answerBlock = $block.find('.answer').length
                        ? $block.find('.answer')
                        : $block.find('.formulation');

                    if (unmatchedCorrects.length > 0) {
                        renderTextHint(
                            $answerBlock,
                            `${matchedAnyRow ? 'Інші правильні відповіді' : 'Правильна відповідь'}: ${unmatchedCorrects.join(' | ')}`,
                            true
                        );
                    } else if (!matchedAnyRow && unmatchedWrongs.length > 0) {
                        renderTextHint(
                            $answerBlock,
                            `Неправильні спроби: ${unmatchedWrongs.join(' | ')}`,
                            false
                        );
                    }

                    continue;
                }

                // 4. ddwtos, shortanswer, numerical, unknown без radio/checkbox
                renderHeaderStatus($block, deducedCorrects.length > 0, false, wrongList.length, 0);
                const $answerBlock = $block.find('.answer').length
                    ? $block.find('.answer')
                    : $block.find('.formulation');

                if ($answerBlock.length) {
                    const hintText = deducedCorrects.length
                        ? `Правильна відповідь: ${deducedCorrects.join(' | ')}`
                        : `Неправильні спроби: ${wrongList.join(' | ')}`;
                    renderTextHint($answerBlock, hintText, deducedCorrects.length > 0);
                }
            }
        } finally {
            reconnectQuizObserver();
        }
    }

    async function toggleStorageFlag(key) {
        const current = await chrome.storage.local.get({ [key]: true });
        const nextValue = !current[key];
        await chrome.storage.local.set({ [key]: nextValue });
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

    $(async function () {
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
                const scraped = await universalMoodleParser();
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

        // Безпечний observer для дорендерених формул (MathJax) або динамічних питань на /mod/quiz/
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
    });
})();