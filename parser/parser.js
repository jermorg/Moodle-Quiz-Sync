import {
    clean,
    normalizeForCompare,
    stripTrailingPeriod,
    stripRightAnswerPrefix,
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
    extractQuestionId,
    extractQuestionTextAndMedia,
    extractOptionData
} from '../shared/utils.js';

const KNOWN_TYPES = [
    'multichoice',
    'truefalse',
    'shortanswer',
    'numerical',
    'match',
    'gapselect',
    'ddwtos'
];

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

function parseQuestionGrade($block) {
    const gradeText = clean($block.find('.grade').text());
    const match = gradeText.match(/([\d,.]+)\s*(?:з|із|из|\/|out of|of)\s*([\d,.]+)/i);
    if (!match) return { earned: null, max: null };

    const earned = parseFloat(match[1].replace(',', '.'));
    const max = parseFloat(match[2].replace(',', '.'));
    if (Number.isNaN(earned) || Number.isNaN(max) || max <= 0) {
        return { earned: null, max: null };
    }
    return { earned, max };
}

function determineQuestionState($block) {
    const feedbackText = normalizeForCompare($block.find('.specificfeedback').text());
    const { earned, max } = parseQuestionGrade($block);

    const hasScore = earned !== null && max !== null && max > 0;
    const isFullScore = hasScore && earned >= max - 1e-9;
    const isZeroScore = hasScore && earned <= 1e-9;
    const isPartialScore = hasScore && earned > 1e-9 && earned < max - 1e-9;

    const isPartial =
        $block.hasClass('partiallycorrect') ||
        isPartialScore ||
        /частково|partially correct|частично/.test(feedbackText);

    if (isPartial) {
        return { isCorrect: false, isWrong: false, isPartial: true };
    }

    if ($block.hasClass('correct') || isFullScore) {
        return { isCorrect: true, isWrong: false, isPartial: false };
    }

    if ($block.hasClass('incorrect') || isZeroScore) {
        return { isCorrect: false, isWrong: true, isPartial: false };
    }

    const fbWrong = /неправильн|incorrect|неверн/.test(feedbackText);
    const fbCorrect = !fbWrong && /правильн|correct|верн/.test(feedbackText);
    return { isCorrect: fbCorrect, isWrong: fbWrong, isPartial: false };
}

function parseSlotRightAnswersFromTemplate(questionText, rawRight, slotOptionsList) {
    if (!rawRight || !Array.isArray(slotOptionsList) || !slotOptionsList.length) {
        return [];
    }

    // 1. Формат із квадратними дужками: "Сонце встає на [сході] і сідає на [заході]."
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

    // 2. Шаблонне зіставлення без дужок (з обмеженням на розмір для безпеки regex)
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

    // Fallback: просте розбиття за комою/крапкою з комою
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

function parseRightAnswerBlock($rightEl, ctx) {
    if (!$rightEl.length) return [];

    const rightMedia = extractMediaSignatures($rightEl);
    const rawText = stripRightAnswerPrefix(extractCleanText($rightEl));
    const combinedRight = [rawText, ...rightMedia.map((m) => `[img:${m}]`)]
        .filter(Boolean)
        .join(' ');

    if (!combinedRight) return [];

    const { qType, answers, questionText, gapSlots, matchRows, dragChoices, isSingleChoice } = ctx;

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
        if (parsedSlots.length) return parsedSlots;
        return [combinedRight];
    }

    if (qType === 'match') {
        const parsedPairs = parseMatchRightAnswers(rawText, matchRows);
        if (parsedPairs.length) return parsedPairs;
        return [combinedRight];
    }

    if (qType === 'ddwtos') {
        const ddSlots = dragChoices.length
            ? Array.from({ length: ctx.ddSlotCount }, (_, idx) => ({
                slotNum: idx + 1,
                options: dragChoices
            }))
            : [];
        const parsedDd = parseSlotRightAnswersFromTemplate(questionText, rawText, ddSlots);
        if (parsedDd.length) return parsedDd;
        return [combinedRight];
    }

    if (qType === 'shortanswer' || qType === 'numerical') {
        return [stripTrailingPeriod(combinedRight)];
    }

    // unknown або кастомний тип плагіна
    if (answers.length) {
        const matched = extractMatchingAnswersFromText(combinedRight, answers, { qType });
        if (matched.length) return matched;
    }
    return [combinedRight];
}

export function universalMoodleParser() {
    const $ = window.jQuery;
    const results = [];

    $('.que').each((_, blockEl) => {
        const $block = $(blockEl);
        if ($block.hasClass('informationitem')) return;

        const qid = extractQuestionId($block);
        const qType = KNOWN_TYPES.find((t) => $block.hasClass(t)) || 'unknown';
        const { questionText, qMedia } = extractQuestionTextAndMedia($block, qType);

        if (!questionText && !qMedia.length) return;

        const answers = [];
        const selectedAnswers = [];
        const rowCorrects = [];
        const rowWrongs = [];
        const gapSlots = [];
        const matchRows = [];
        const dragChoices = [];
        let ddSlotCount = 0;
        let isSingleChoice = false;

        // 1. Radio / Checkbox (multichoice, truefalse, кастомні типи)
        if (qType !== 'gapselect' && qType !== 'match' && qType !== 'ddwtos') {
            const inputTypes = [];
            $block.find('.answer > div, .answer tr').each((_, rowEl) => {
                const opt = extractOptionData(rowEl);
                if (!opt || !opt.fullOption) return;

                inputTypes.push(opt.inputType);
                answers.push(opt.fullOption);

                if (opt.isChecked) {
                    selectedAnswers.push(opt.fullOption);
                }

                const rowState = extractCorrectnessFromElement(rowEl);
                if (rowState === 'correct') {
                    uniquePush(rowCorrects, opt.fullOption, qType);
                } else if (rowState === 'wrong' && opt.isChecked) {
                    uniquePush(rowWrongs, opt.fullOption, qType);
                }
            });

            if (inputTypes.length > 0 && inputTypes.every((t) => t === 'radio')) {
                isSingleChoice = true;
            }
        }

        // 2. Текстові та числові поля (shortanswer, numerical)
        if (!answers.length && qType !== 'gapselect' && qType !== 'match' && qType !== 'ddwtos') {
            const $textInput = $block.find('.answer input[type="text"], .answer input[type="number"]').first();
            const textVal = clean($textInput.val());
            if (textVal) selectedAnswers.push(textVal);
        }

        // 3. gapselect (випадаючі списки в тексті)
        if (qType === 'gapselect') {
            $block.find('.qtext select').each((idx, selEl) => {
                const $sel = $(selEl);
                const slotNum = idx + 1;
                const slotOpts = [];

                $sel.find('option').each((_, optEl) => {
                    const val = $(optEl).attr('value');
                    const txt = clean($(optEl).text());
                    if (val && val !== '0' && txt) {
                        slotOpts.push(txt);
                        answers.push(`[${slotNum}] ${txt}`);
                    }
                });

                gapSlots.push({ slotNum, options: slotOpts });

                const chosenVal = $sel.val();
                const chosenText = clean($sel.find('option:selected').text());
                if (chosenText && chosenVal && chosenVal !== '0') {
                    const slotAnswer = `[${slotNum}] ${chosenText}`;
                    selectedAnswers.push(slotAnswer);

                    const controlEl = selEl.closest('span.control') || selEl;
                    const slotState = extractCorrectnessFromElement(controlEl);
                    if (slotState === 'correct') {
                        uniquePush(rowCorrects, slotAnswer, qType);
                    } else if (slotState === 'wrong') {
                        uniquePush(rowWrongs, slotAnswer, qType);
                    }
                }
            });
        }

        // 4. match (відповідності)
        if (qType === 'match') {
            $block.find('.answer tr').each((_, trEl) => {
                const $tr = $(trEl);
                const $sel = $tr.find('select').first();
                if (!$sel.length) return;

                const rowLabel = extractMatchRowLabel($tr.find('td.text').first());
                if (!rowLabel) return;

                const opts = [];
                $sel.find('option').each((_, optEl) => {
                    const val = $(optEl).attr('value');
                    const txt = clean($(optEl).text());
                    if (val && val !== '0' && txt) {
                        opts.push(txt);
                    }
                });

                answers.push(rowLabel);
                matchRows.push({ rowLabel, options: opts });

                const chosenVal = $sel.val();
                const chosenText = clean($sel.find('option:selected').text());
                if (chosenText && chosenVal && chosenVal !== '0') {
                    const pairStr = `${rowLabel} -> ${chosenText}`;
                    selectedAnswers.push(pairStr);

                    const state =
                        extractCorrectnessFromElement($tr.find('td.control')[0]) ||
                        extractCorrectnessFromElement(trEl);

                    if (state === 'correct') {
                        uniquePush(rowCorrects, pairStr, qType);
                    } else if (state === 'wrong') {
                        uniquePush(rowWrongs, pairStr, qType);
                    }
                }
            });
        }

        // 5. ddwtos (перетягування в текст)
        if (qType === 'ddwtos') {
            const seenChoices = new Set();
            $block.find('.answercontainer .draghome').each((_, chipEl) => {
                const txt = extractCleanText(chipEl);
                if (txt && !seenChoices.has(normalizeForCompare(txt))) {
                    seenChoices.add(normalizeForCompare(txt));
                    dragChoices.push(txt);
                    answers.push(txt);
                }
            });

            const dropNodes = $block.find('.qtext span.drop').filter(
                (_, el) => !el.classList.contains('draghome') && !el.closest('.answercontainer')
            );
            ddSlotCount = dropNodes.length;

            dropNodes.each((idx, dropEl) => {
                const slotNum = idx + 1;
                const placeMatch = (dropEl.className || '').match(/\bplace(\d+)\b/);
                const inplaceEl = placeMatch
                    ? $block.find(`.qtext .placed.inplace${placeMatch[1]}`).first()[0]
                    : null;

                const placedText = inplaceEl ? extractCleanText(inplaceEl) : '';
                if (placedText) {
                    const slotAnswer = `[${slotNum}] ${placedText}`;
                    selectedAnswers.push(slotAnswer);

                    const state =
                        extractCorrectnessFromElement(inplaceEl) ||
                        extractCorrectnessFromElement(dropEl);

                    if (state === 'correct') {
                        uniquePush(rowCorrects, slotAnswer, qType);
                    } else if (state === 'wrong') {
                        uniquePush(rowWrongs, slotAnswer, qType);
                    }
                }
            });
        }

        const { isCorrect, isWrong, isPartial } = determineQuestionState($block);

        const correctAnswers = [];
        const wrongAnswers = [];

        for (const rc of rowCorrects) uniquePush(correctAnswers, rc, qType);
        for (const rw of rowWrongs) uniquePush(wrongAnswers, rw, qType);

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
            for (const sa of selectedAnswers) {
                uniquePush(correctAnswers, sa, qType);
            }
        } else if (isWrong && canInferAllWrong && selectedAnswers.length && !rowCorrects.length) {
            for (const sa of selectedAnswers) {
                uniquePush(wrongAnswers, sa, qType);
            }
        }

        const $rightEl = $block.find('.rightanswer').first();
        const shouldParseRightBlock =
            $rightEl.length > 0 && (
                !correctAnswers.length ||
                isPartial ||
                (qType === 'gapselect' && correctAnswers.length < gapSlots.length) ||
                (qType === 'match' && correctAnswers.length < matchRows.length) ||
                (qType === 'ddwtos' && ddSlotCount > 0 && correctAnswers.length < ddSlotCount)
            );

        if (shouldParseRightBlock) {
            const parsedRight = parseRightAnswerBlock($rightEl, {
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

        // Гарантуємо відсутність конфлікту між correct_answers і wrong_answers
        const finalWrongs = wrongAnswers.filter(
            (w) => !correctAnswers.some((c) => answersMatch(c, w, { qType }))
        );

        const fingerprint = buildQuestionFingerprint(questionText, qMedia, answers);
        const primaryKey = qid ? `qid:${qid}` : `fp:${fingerprint}`;

        results.push({
            key: primaryKey,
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
    });

    return results;
}