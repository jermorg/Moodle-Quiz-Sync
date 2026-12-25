import {
    KNOWN_TYPES,
    clean,
    normalizeForCompare,
    stripTrailingPeriod,
    stripRightAnswerPrefix,
    parseScorePair,
    buildQuestionFingerprint,
    detectTrueFalseCanonical,
    answersMatch,
    findMatchingOption,
    extractMatchingAnswersFromText,
    matchPairToRow,
    extractCorrectnessFromElement,
    extractMediaSignatures,
    extractCleanText,
    extractMatchRowLabel,
    extractActivityTestId,
    extractTestId,
    extractQuestionId,
    extractQuestionTextAndMedia,
    extractOptionData
} from '../shared/utils.js';

function uniquePush(list, value, qType = null) {
    const cleaned = clean(value);
    if (!cleaned) return false;
    if (list.some((existing) => answersMatch(existing, cleaned, { qType }))) {
        return false;
    }
    list.push(cleaned);
    return true;
}

function escapeRegex(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function readSelectOptions(selectEl) {
    const options = [];
    for (const optEl of selectEl.querySelectorAll('option')) {
        const val = optEl.getAttribute('value');
        const txt = clean(optEl.textContent);
        if (val && val !== '0' && txt) {
            options.push(txt);
        }
    }
    const chosenVal = selectEl.value;
    const selectedOpt = selectEl.options[selectEl.selectedIndex];
    const chosenText = selectedOpt ? clean(selectedOpt.textContent) : '';
    return {
        options,
        chosenVal,
        chosenText: chosenVal && chosenVal !== '0' ? chosenText : ''
    };
}

export function readQuestionDom(blockEl) {
    if (!blockEl || blockEl.classList.contains('informationitem')) return null;

    const qid = extractQuestionId(blockEl);
    const qType = KNOWN_TYPES.find((t) => blockEl.classList.contains(t)) || 'unknown';
    const { questionText, qMedia } = extractQuestionTextAndMedia(blockEl, qType);

    if (!questionText && !qMedia.length) return null;

    const answers = [];
    const rowItems = [];
    const gapSlots = [];
    const matchRows = [];
    const dragChoices = [];
    const ddSlots = [];
    let textInputVal = '';

    if (qType === 'gapselect') {
        blockEl.querySelectorAll('.qtext select').forEach((selEl, idx) => {
            const slotNum = idx + 1;
            const { options, chosenText } = readSelectOptions(selEl);
            for (const txt of options) {
                answers.push(`[${slotNum}] ${txt}`);
            }
            gapSlots.push({ slotNum, selectEl: selEl, options, chosenText });
        });
    } else if (qType === 'match') {
        for (const trEl of blockEl.querySelectorAll('.answer tr')) {
            const selEl = trEl.querySelector('select');
            if (!selEl) continue;

            const rowLabel = extractMatchRowLabel(trEl.querySelector('td.text'));
            if (!rowLabel) continue;

            const { options, chosenText } = readSelectOptions(selEl);
            answers.push(rowLabel);
            matchRows.push({ rowLabel, trEl, selectEl: selEl, options, chosenText });
        }
    } else if (qType === 'ddwtos') {
        const seenChoices = new Set();
        for (const chipEl of blockEl.querySelectorAll('.answercontainer .draghome')) {
            const txt = extractCleanText(chipEl);
            const norm = normalizeForCompare(txt);
            if (txt && !seenChoices.has(norm)) {
                seenChoices.add(norm);
                dragChoices.push(txt);
                answers.push(txt);
            }
        }

        const dropNodes = Array.from(blockEl.querySelectorAll('.qtext span.drop')).filter(
            (el) => !el.classList.contains('draghome') && !el.closest('.answercontainer')
        );

        dropNodes.forEach((dropEl, idx) => {
            const slotNum = idx + 1;
            const placeMatch = (dropEl.className || '').match(/\bplace(\d+)\b/);
            const inplaceEl = placeMatch
                ? blockEl.querySelector(`.qtext .placed.inplace${placeMatch[1]}`)
                : null;
            const placedText = inplaceEl ? extractCleanText(inplaceEl) : '';
            ddSlots.push({ slotNum, dropEl, inplaceEl, placedText });
        });
    } else {
        for (const rowEl of blockEl.querySelectorAll('.answer > div, .answer tr')) {
            const opt = extractOptionData(rowEl);
            if (!opt || !opt.fullOption) continue;

            rowItems.push({
                rowEl,
                optionText: opt.fullOption,
                inputType: opt.inputType,
                isChecked: opt.isChecked
            });
            answers.push(opt.fullOption);
        }

        if (!answers.length) {
            const textInput = blockEl.querySelector('.answer input[type="text"], .answer input[type="number"]');
            textInputVal = clean(textInput?.value || '');
        }
    }

    const isSingleChoice = rowItems.length > 0 && rowItems.every((r) => r.inputType === 'radio');
    const fingerprint = buildQuestionFingerprint(questionText, qMedia, answers);

    return {
        qid,
        qType,
        questionText,
        qMedia,
        answers,
        rowItems,
        gapSlots,
        matchRows,
        dragChoices,
        ddSlots,
        textInputVal,
        isSingleChoice,
        fingerprint
    };
}

function determineQuestionState(blockEl) {
    const feedbackText = normalizeForCompare(blockEl.querySelector('.specificfeedback')?.textContent || '');
    const gradeText = blockEl.querySelector('.grade')?.textContent || '';
    const parsedGrade = parseScorePair(gradeText);
    const earned = parsedGrade ? parsedGrade.earned : null;
    const max = parsedGrade ? parsedGrade.max : null;

    const hasScore = earned !== null && max !== null && max > 0;
    const isFullScore = hasScore && earned >= max - 1e-9;
    const isZeroScore = hasScore && earned <= 1e-9;
    const isPartialScore = hasScore && earned > 1e-9 && earned < max - 1e-9;

    const isPartial =
        blockEl.classList.contains('partiallycorrect') ||
        isPartialScore ||
        /частково|partially correct|частично/.test(feedbackText);

    if (isPartial) return { isCorrect: false, isWrong: false, isPartial: true };
    if (blockEl.classList.contains('correct') || isFullScore) return { isCorrect: true, isWrong: false, isPartial: false };
    if (blockEl.classList.contains('incorrect') || isZeroScore) return { isCorrect: false, isWrong: true, isPartial: false };

    const fbWrong = /неправильн|incorrect|неверн/.test(feedbackText);
    const fbCorrect = !fbWrong && /правильн|correct|верн/.test(feedbackText);
    return { isCorrect: fbCorrect, isWrong: fbWrong, isPartial: false };
}

function parseSlotRightAnswersFromTemplate(questionText, rawRight, slotOptionsList) {
    if (!rawRight || !Array.isArray(slotOptionsList) || !slotOptionsList.length) {
        return [];
    }

    const bracketMatches = [];
    const bracketRe = /\[([^\]]+)\]/g;
    let m;
    while ((m = bracketRe.exec(rawRight)) !== null) {
        bracketMatches.push(clean(m[1]));
    }

    if (bracketMatches.length === slotOptionsList.length) {
        const matched = [];
        let allValid = true;
        for (let i = 0; i < slotOptionsList.length; i++) {
            const optMatch = findMatchingOption(bracketMatches[i], slotOptionsList[i].options);
            if (!optMatch) {
                allValid = false;
                break;
            }
            matched.push(`[${slotOptionsList[i].slotNum}] ${optMatch}`);
        }
        if (allValid) return matched;
    }

    if (questionText && slotOptionsList.length <= 10 && rawRight.length <= 2000) {
        const parts = [];
        let remainingQ = questionText;
        let validTemplate = true;

        for (let i = 0; i < slotOptionsList.length; i++) {
            const marker = `[${slotOptionsList[i].slotNum}]`;
            const idx = remainingQ.indexOf(marker);
            if (idx === -1) {
                validTemplate = false;
                break;
            }
            parts.push(remainingQ.slice(0, idx));
            remainingQ = remainingQ.slice(idx + marker.length);
        }
        parts.push(remainingQ);

        if (validTemplate) {
            let pattern = '^';
            for (let i = 0; i < parts.length; i++) {
                const seg = clean(parts[i]);
                if (seg) {
                    pattern += escapeRegex(seg)
                        .replace(/[\u2013\u2014\u2212-]/g, '[\\u2013\\u2014\\u2212-]')
                        .replace(/\s+/g, '\\s+');
                }
                if (i < slotOptionsList.length) {
                    pattern += '\\s*(.+?)\\s*';
                }
            }
            pattern += '\\.?$';

            try {
                const re = new RegExp(pattern, 'i');
                const cap = clean(rawRight).match(re);
                if (cap && cap.length === slotOptionsList.length + 1) {
                    const matched = [];
                    let allValid = true;
                    for (let i = 0; i < slotOptionsList.length; i++) {
                        const optMatch = findMatchingOption(cap[i + 1], slotOptionsList[i].options);
                        if (!optMatch) {
                            allValid = false;
                            break;
                        }
                        matched.push(`[${slotOptionsList[i].slotNum}] ${optMatch}`);
                    }
                    if (allValid) return matched;
                }
            } catch {}
        }
    }

    return [];
}

function parseMatchRightAnswers(rawRight, matchRows) {
    if (!rawRight || !Array.isArray(matchRows) || !matchRows.length) return [];

    const rowLabels = matchRows.map((r) => r.rowLabel);
    const rowByLabel = new Map(matchRows.map((r) => [r.rowLabel, r]));
    const text = clean(stripTrailingPeriod(rawRight));

    const sortedRows = [...rowLabels].sort((a, b) => b.length - a.length);
    const hits = [];
    const occupied = [];
    const overlaps = (s, e) => occupied.some(([os, oe]) => s < oe && e > os);
    const arrowRe = /^\s*(?:→|->)\s*/;
    const isValidBoundary = (ch) => !ch || /[\s,;:.\(\)'"«»„“”]/.test(ch);

    for (const rowLabel of sortedRows) {
        if (!rowLabel) continue;
        const escaped = escapeRegex(rowLabel)
            .replace(/[\u2013\u2014\u2212-]/g, '[\\u2013\\u2014\\u2212-]')
            .replace(/\s+/g, '\\s+');
        const re = new RegExp(escaped, 'gi');
        let m;
        while ((m = re.exec(text)) !== null) {
            const start = m.index;
            const end = start + m[0].length;
            const prevCh = start > 0 ? text[start - 1] : '';
            if (isValidBoundary(prevCh) && arrowRe.test(text.slice(end)) && !overlaps(start, end)) {
                hits.push({ rowLabel, start });
                occupied.push([start, end]);
                break;
            }
        }
    }

    const parsed = [];
    if (hits.length > 0) {
        hits.sort((a, b) => a.start - b.start);
        for (let i = 0; i < hits.length; i++) {
            const start = hits[i].start;
            const end = i + 1 < hits.length ? hits[i + 1].start : text.length;
            const segment = text.slice(start, end).replace(/[,;\s]+$/, '').trim();
            const pair = matchPairToRow(segment, rowLabels);
            if (!pair) continue;

            const rowInfo = rowByLabel.get(pair.rowLabel);
            const matchedOpt = rowInfo ? findMatchingOption(pair.answerText, rowInfo.options) : null;
            if (matchedOpt) {
                parsed.push(`${pair.rowLabel} -> ${matchedOpt}`);
            }
        }
        if (parsed.length > 0) return parsed;
    }

    for (const chunk of text.split(/\s*[;,]\s*/).filter(Boolean)) {
        const pair = matchPairToRow(chunk, rowLabels);
        if (!pair) continue;
        const rowInfo = rowByLabel.get(pair.rowLabel);
        const matchedOpt = rowInfo ? findMatchingOption(pair.answerText, rowInfo.options) : null;
        if (matchedOpt) {
            parsed.push(`${pair.rowLabel} -> ${matchedOpt}`);
        }
    }

    return parsed;
}

function parseRightAnswerBlock(rightEl, ctx) {
    if (!rightEl) return [];

    const rightMedia = extractMediaSignatures(rightEl);
    const rawText = stripRightAnswerPrefix(extractCleanText(rightEl));
    const combinedRight = [rawText, ...rightMedia.map((m) => `[img:${m}]`)]
        .filter(Boolean)
        .join(' ');

    if (!combinedRight) return [];

    const { qType, answers, questionText, gapSlots, matchRows, dragChoices, ddSlotCount, isSingleChoice } = ctx;

    if (qType === 'truefalse') {
        const matched = findMatchingOption(rawText, answers, { qType: 'truefalse' });
        if (matched) return [matched];

        const canonical = detectTrueFalseCanonical(rawText);
        if (canonical) {
            const byCanonical = answers.find((a) => detectTrueFalseCanonical(a) === canonical);
            if (byCanonical) return [byCanonical];
        }
        return [stripTrailingPeriod(rawText)];
    }

    if (qType === 'multichoice') {
        if (answers.length) {
            const matched = extractMatchingAnswersFromText(combinedRight, answers, { qType });
            if (matched.length) return matched;
        }
        return [isSingleChoice ? stripTrailingPeriod(combinedRight) : combinedRight];
    }

    if (qType === 'gapselect') {
        const parsedSlots = parseSlotRightAnswersFromTemplate(questionText, rawText, gapSlots);
        return parsedSlots.length ? parsedSlots : [combinedRight];
    }

    if (qType === 'match') {
        const parsedPairs = parseMatchRightAnswers(rawText, matchRows);
        return parsedPairs.length ? parsedPairs : [combinedRight];
    }

    if (qType === 'ddwtos') {
        const ddSlots = dragChoices.length
            ? Array.from({ length: ddSlotCount }, (_, idx) => ({
                slotNum: idx + 1,
                options: dragChoices
            }))
            : [];
        const parsedDd = parseSlotRightAnswersFromTemplate(questionText, rawText, ddSlots);
        return parsedDd.length ? parsedDd : [combinedRight];
    }

    if (qType === 'shortanswer' || qType === 'numerical') {
        return [stripTrailingPeriod(combinedRight)];
    }

    if (answers.length) {
        const matched = extractMatchingAnswersFromText(combinedRight, answers, { qType });
        if (matched.length) return matched;
    }
    return [combinedRight];
}

export function universalMoodleParser() {
    const results = [];

    for (const blockEl of document.querySelectorAll('.que')) {
        const q = readQuestionDom(blockEl);
        if (!q) continue;

        const {
            qid,
            qType,
            questionText,
            qMedia,
            answers,
            rowItems,
            gapSlots,
            matchRows,
            dragChoices,
            ddSlots,
            textInputVal,
            isSingleChoice,
            fingerprint
        } = q;

        const selectedAnswers = [];
        const rowCorrects = [];
        const rowWrongs = [];

        for (const item of rowItems) {
            if (item.isChecked) selectedAnswers.push(item.optionText);
            const rowState = extractCorrectnessFromElement(item.rowEl);
            if (rowState === 'correct') {
                uniquePush(rowCorrects, item.optionText, qType);
            } else if (rowState === 'wrong' && item.isChecked) {
                uniquePush(rowWrongs, item.optionText, qType);
            }
        }

        if (textInputVal) selectedAnswers.push(textInputVal);

        for (const slot of gapSlots) {
            if (!slot.chosenText) continue;
            const slotAnswer = `[${slot.slotNum}] ${slot.chosenText}`;
            selectedAnswers.push(slotAnswer);

            const controlEl = slot.selectEl.closest('span.control') || slot.selectEl;
            const slotState = extractCorrectnessFromElement(controlEl);
            if (slotState === 'correct') uniquePush(rowCorrects, slotAnswer, qType);
            else if (slotState === 'wrong') uniquePush(rowWrongs, slotAnswer, qType);
        }

        for (const row of matchRows) {
            if (!row.chosenText) continue;
            const pairStr = `${row.rowLabel} -> ${row.chosenText}`;
            selectedAnswers.push(pairStr);

            const state =
                extractCorrectnessFromElement(row.trEl.querySelector('td.control')) ||
                extractCorrectnessFromElement(row.trEl);
            if (state === 'correct') uniquePush(rowCorrects, pairStr, qType);
            else if (state === 'wrong') uniquePush(rowWrongs, pairStr, qType);
        }

        for (const slot of ddSlots) {
            if (!slot.placedText) continue;
            const slotAnswer = `[${slot.slotNum}] ${slot.placedText}`;
            selectedAnswers.push(slotAnswer);

            const state =
                extractCorrectnessFromElement(slot.inplaceEl) ||
                extractCorrectnessFromElement(slot.dropEl);
            if (state === 'correct') uniquePush(rowCorrects, slotAnswer, qType);
            else if (state === 'wrong') uniquePush(rowWrongs, slotAnswer, qType);
        }

        const { isCorrect, isWrong, isPartial } = determineQuestionState(blockEl);
        const correctAnswers = [];
        const wrongAnswers = [];

        for (const rc of rowCorrects) uniquePush(correctAnswers, rc, qType);
        for (const rw of rowWrongs) uniquePush(wrongAnswers, rw, qType);

        const ddSlotCount = ddSlots.length;
        const canInferAllWrong =
            isSingleChoice ||
            qType === 'shortanswer' ||
            qType === 'numerical' ||
            (selectedAnswers.length === 1 && (
                (qType === 'gapselect' && gapSlots.length === 1) ||
                (qType === 'match' && matchRows.length === 1) ||
                (qType === 'ddwtos' && ddSlotCount === 1)
            ));

        if (isCorrect && selectedAnswers.length) {
            for (const sa of selectedAnswers) uniquePush(correctAnswers, sa, qType);
        } else if (isWrong && canInferAllWrong && selectedAnswers.length && !rowCorrects.length) {
            for (const sa of selectedAnswers) uniquePush(wrongAnswers, sa, qType);
        }

        const rightEl = blockEl.querySelector('.rightanswer');
        const shouldParseRightBlock =
            Boolean(rightEl) && (
                !correctAnswers.length ||
                isPartial ||
                (qType === 'gapselect' && correctAnswers.length < gapSlots.length) ||
                (qType === 'match' && correctAnswers.length < matchRows.length) ||
                (qType === 'ddwtos' && ddSlotCount > 0 && correctAnswers.length < ddSlotCount)
            );

        if (shouldParseRightBlock) {
            const parsedRight = parseRightAnswerBlock(rightEl, {
                qType,
                answers,
                questionText,
                gapSlots,
                matchRows,
                dragChoices,
                ddSlotCount,
                isSingleChoice
            });
            for (const ans of parsedRight) {
                uniquePush(correctAnswers, ans, qType);
            }
        }

        const finalWrongs = wrongAnswers.filter(
            (w) => !correctAnswers.some((c) => answersMatch(c, w, { qType }))
        );

        results.push({
            key: qid ? `qid:${qid}` : `fp:${fingerprint}`,
            qid,
            fingerprint,
            type: qType,
            question: questionText,
            media: qMedia,
            answers,
            correct_answers: correctAnswers,
            wrong_answers: finalWrongs,
            user_selected: selectedAnswers
        });
    }

    return results;
}

export function extractCourseContext() {
    const path = window.location.pathname;
    let courseId = null;
    let courseName = '';

    if (path.includes('/course/view.php')) {
        courseId = new URLSearchParams(window.location.search).get('id');
        const h1 = document.querySelector('#page-header .page-header-headings h1, #page-header h1');
        courseName = clean(h1?.textContent || '');
    }

    if (!courseId) {
        const bodyMatch = document.body.className.match(/\bcourse-(\d+)\b/);
        if (bodyMatch && bodyMatch[1] !== '1') {
            courseId = bodyMatch[1];
        }
    }

    const courseCrumb = document.querySelector('.breadcrumb a[href*="/course/view.php"]');
    if (courseCrumb) {
        if (!courseId) {
            try {
                courseId = new URL(courseCrumb.getAttribute('href'), window.location.origin).searchParams.get('id');
            } catch {}
        }
        if (!courseName) {
            courseName = clean(courseCrumb.getAttribute('title') || courseCrumb.textContent);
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

export function extractCurrentQuizName(courseName = null) {
    const path = window.location.pathname;

    const quizCrumb = document.querySelector('.breadcrumb a[href*="/mod/quiz/view.php"]');
    if (quizCrumb) {
        const crumbName = clean(quizCrumb.getAttribute('title') || quizCrumb.textContent);
        if (crumbName && crumbName !== courseName) return crumbName;
    }

    if (path.includes('/mod/quiz/view.php')) {
        const crumbs = document.querySelectorAll('.breadcrumb li.breadcrumb-item');
        const lastCrumb = crumbs[crumbs.length - 1];
        if (lastCrumb) {
            const clone = lastCrumb.cloneNode(true);
            clone.querySelectorAll('.accesshide').forEach((el) => el.remove());
            const lastCrumbText = clean(clone.textContent);
            if (lastCrumbText && lastCrumbText !== courseName) {
                return lastCrumbText;
            }
        }

        const h1 = document.querySelector('#page-header .page-header-headings h1, #page-header h1');
        const pageHeading = clean(h1?.textContent || '');
        if (pageHeading && pageHeading !== courseName) {
            return pageHeading;
        }
    }

    return null;
}

export function extractCourseActivities() {
    const activities = [];
    const seen = new Set();

    for (const liEl of document.querySelectorAll('ul[data-for="cmlist"] li.activity.modtype_quiz, li.activity.quiz')) {
        const testId = extractActivityTestId(liEl);
        if (!testId || seen.has(testId)) continue;
        seen.add(testId);

        const instanceNameEl = liEl.querySelector('.activityname .instancename');
        const activityNameEl = liEl.querySelector('.activityname');
        let testName = null;

        if (instanceNameEl) {
            const clone = instanceNameEl.cloneNode(true);
            clone.querySelectorAll('.accesshide, .moodle-helper-test-badge, .moodle-helper-personal-badge')
                .forEach((el) => el.remove());
            testName = clean(clone.textContent) || null;
        }

        activities.push({
            testId,
            testName,
            liEl,
            instanceNameEl,
            activityNameEl,
            cardEl: liEl.querySelector('.activity-item[data-region="activity-card"]')
        });
    }

    return activities;
}

export function extractPageTestOutcome() {
    const path = window.location.pathname;
    const testId = extractTestId();
    if (!testId) return null;

    if (path.includes('/mod/quiz/review.php')) {
        let foundScore = null;
        for (const tr of document.querySelectorAll('table.quizreviewsummary tr')) {
            const label = clean(tr.querySelector('th')?.textContent || '').toLowerCase();
            if (label.includes('оцінка') || label.includes('бали') || label.includes('grade') || label.includes('mark')) {
                const parsed = parseScorePair(tr.querySelector('td')?.textContent || '');
                if (parsed) {
                    foundScore = parsed;
                    break;
                }
            }
        }
        return { testId, isCompleted: true, scoreObj: foundScore };
    }

    if (path.includes('/mod/quiz/view.php')) {
        let bestScore = parseScorePair(document.querySelector('#feedback')?.textContent || '');

        const rows = document.querySelectorAll('table.quizattemptsummary tbody tr');
        if (!bestScore) {
            for (const tr of rows) {
                const parsed = parseScorePair(tr.textContent || '');
                if (parsed && (!bestScore || parsed.earned > bestScore.earned)) {
                    bestScore = parsed;
                }
            }
        }

        if (bestScore || rows.length > 0) {
            return { testId, isCompleted: true, scoreObj: bestScore };
        }
    }

    return null;
}
