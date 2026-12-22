const TRUE_TOKENS = new Set([
    'правильно',
    'вірно',
    'так',
    'істина',
    'правда',
    'true',
    'yes',
    'верно',
    'истина'
]);

const FALSE_TOKENS = new Set([
    'неправильно',
    'невірно',
    'ні',
    'хиба',
    'хибно',
    'неправда',
    'false',
    'no',
    'неверно',
    'ложь'
]);

const NOISE_TEXT_SELECTORS = [
    '.accesshide',
    '.sr-only',
    '.answernumber',
    '.questionflag',
    '.questioncorrectnessicon',
    '.specificfeedback',
    '.moodle-helper-badge',
    '.moodle-helper-text-hint',
    '.moodle-helper-header-status',
    '.MathJax_Preview',
    'mjx-assistive-mml',
    '.MJX_Assistive_MathML'
].join(', ');

const MATHJAX_VISUAL_SELECTORS = [
    '.MathJax',
    '.MathJax_Display',
    '.MathJax_CHTML',
    '.MathJax_SVG',
    '.MathJax_CHTML_Display',
    '.MathJax_SVG_Display'
].join(', ');

const RIGHT_ANSWER_PREFIX_RE = /^(?:правильна\s+відповідь|правильні\s+відповіді|правильною\s+відповіддю\s+є|правильними\s+відповідями\s+є|the\s+correct\s+answer\s+is|the\s+correct\s+answers\s+are|правильный\s+ответ|правильные\s+ответы)\s*:?\s*/i;

function toDomElement(input) {
    if (!input) return null;
    if (typeof input === 'object' && input.jquery) return input[0] || null;
    return input.nodeType === 1 ? input : null;
}

function stripOuterQuotes(str) {
    return str
        .replace(/^['"«»„“”]+|['"«»„“”]+$/g, '')
        .trim();
}

export const clean = (str) => String(str ?? '')
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[’‘`ʼ]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

export const normalizeForCompare = (str) => clean(str)
    .replace(/[\u2013\u2014\u2212]/g, '-')
    .toLowerCase();

export const stripOptionPrefix = (str) =>
    clean(str).replace(/^(?:[0-9]+|[a-zа-яіїєґ])[.)]\s+/i, '').trim();

export const stripTrailingPeriod = (str) => {
    const s = clean(str);
    if (s.endsWith('...') || s.endsWith('…')) return s;
    return s.replace(/\.$/, '').trim();
};

export const stripRightAnswerPrefix = (str) =>
    clean(str).replace(RIGHT_ANSWER_PREFIX_RE, '').trim();

export const makeHash = (str) => {
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
    }
    return (hash >>> 0).toString(16);
};

export function buildQuestionFingerprint(questionText, media = [], answers = []) {
    const qText = normalizeForCompare(questionText);
    const mediaPart = Array.isArray(media) ? [...media].sort().join(',') : '';
    const optionsPart = Array.isArray(answers)
        ? answers.map(normalizeForCompare).sort().join('|')
        : '';
    return makeHash(`${qText}::${mediaPart}::${optionsPart}`);
}

export function detectTrueFalseCanonical(text, inputEl = null) {
    const el = toDomElement(inputEl);
    if (el) {
        const id = (el.id || '').toLowerCase();
        if (/answertrue$/.test(id)) return 'true';
        if (/answerfalse$/.test(id)) return 'false';

        const val = el.getAttribute('value');
        if (val === '1') return 'true';
        if (val === '0') return 'false';
    }

    let normalized = normalizeForCompare(text);
    if (!normalized) return null;

    normalized = stripOuterQuotes(normalized);
    normalized = stripTrailingPeriod(normalized);
    normalized = stripOuterQuotes(normalized);

    if (TRUE_TOKENS.has(normalized)) return 'true';
    if (FALSE_TOKENS.has(normalized)) return 'false';
    return null;
}

export function answersMatch(a, b, { qType = null, allowTrailingDot = true } = {}) {
    const ca = clean(a);
    const cb = clean(b);
    if (!ca || !cb) return false;
    if (ca === cb) return true;

    const na = normalizeForCompare(ca);
    const nb = normalizeForCompare(cb);
    if (na === nb) return true;

    if (qType === 'truefalse') {
        const tfa = detectTrueFalseCanonical(ca);
        const tfb = detectTrueFalseCanonical(cb);
        if (tfa && tfb) return tfa === tfb;
    }

    if (allowTrailingDot) {
        const da = normalizeForCompare(stripTrailingPeriod(ca));
        const db = normalizeForCompare(stripTrailingPeriod(cb));
        if (da && da === db) return true;
    }

    return false;
}

export function findMatchingOption(candidate, options, { qType = null } = {}) {
    if (!candidate || !Array.isArray(options) || !options.length) return null;

    const cClean = clean(candidate);
    if (!cClean) return null;

    // 1. Точний збіг після clean()
    const exact = options.find((opt) => clean(opt) === cClean);
    if (exact) return exact;

    // 2. Регістронезалежний / дефісо-нормалізований збіг
    const cNorm = normalizeForCompare(cClean);
    const normMatches = options.filter((opt) => normalizeForCompare(opt) === cNorm);
    if (normMatches.length > 0) {
        return normMatches[0];
    }

    // 3. Канонічний збіг для true/false (Правильно / Вірно / True / 'Правильно.')
    if (qType === 'truefalse') {
        const cTf = detectTrueFalseCanonical(cClean);
        if (cTf) {
            const tfMatches = options.filter((opt) => detectTrueFalseCanonical(opt) === cTf);
            if (tfMatches.length === 1) return tfMatches[0];
        }
    }

    // 4. Збіг без однієї крапки в кінці (лише якщо це не викликає колізії між варіантами)
    const cNoDot = normalizeForCompare(stripTrailingPeriod(cClean));
    if (cNoDot) {
        const dotMatches = options.filter(
            (opt) => normalizeForCompare(stripTrailingPeriod(opt)) === cNoDot
        );
        const uniqueDotKeys = new Set(dotMatches.map((opt) => normalizeForCompare(opt)));
        if (uniqueDotKeys.size === 1) return dotMatches[0];
    }

    return null;
}

function findOptionSpanInText(haystack, needle) {
    if (!needle) return -1;
    const isBoundaryBefore = (ch) => !ch || /[\s,;:|•·"'«»„“”]/.test(ch);
    const isBoundaryAfter = (ch, nextCh) =>
        !ch ||
        /[\s,;:|•·"'«»„“”]/.test(ch) ||
        (ch === '.' && (!nextCh || /[\s,;:|]/.test(nextCh)));

    let fromIndex = 0;
    while (fromIndex <= haystack.length - needle.length) {
        const idx = haystack.indexOf(needle, fromIndex);
        if (idx === -1) return -1;

        const charBefore = idx > 0 ? haystack[idx - 1] : '';
        const afterPos = idx + needle.length;
        const charAfter = afterPos < haystack.length ? haystack[afterPos] : '';
        const nextAfter = afterPos + 1 < haystack.length ? haystack[afterPos + 1] : '';

        if (isBoundaryBefore(charBefore) && isBoundaryAfter(charAfter, nextAfter)) {
            return idx;
        }
        fromIndex = idx + 1;
    }
    return -1;
}

export function extractMatchingAnswersFromText(rawText, options, { qType = null } = {}) {
    const cleaned = clean(rawText);
    if (!cleaned || !Array.isArray(options) || !options.length) return [];

    // 1. Повний збіг з одним варіантом
    const direct = findMatchingOption(cleaned, options, { qType });
    if (direct) return [direct];

    if (qType === 'truefalse') return [];

    // 2. Жадібний пошук від найдовших варіантів (безпечно для варіантів із комами та крапкою в кінці)
    const uniqueByNorm = new Map();
    for (const opt of options) {
        const norm = normalizeForCompare(opt);
        if (norm && !uniqueByNorm.has(norm)) {
            uniqueByNorm.set(norm, opt);
        }
    }

    const sortedNorms = Array.from(uniqueByNorm.keys()).sort((a, b) => b.length - a.length);
    let remaining = normalizeForCompare(cleaned);
    const matchedNorms = new Set();

    for (const normOpt of sortedNorms) {
        const idx = findOptionSpanInText(remaining, normOpt);
        if (idx !== -1) {
            matchedNorms.add(normOpt);
            remaining =
                remaining.slice(0, idx) +
                ' | ' +
                remaining.slice(idx + normOpt.length);
        }
    }

    if (!matchedNorms.size) return [];

    const residual = remaining
        .replace(/(?:^|[\s,;:|•·'"«»„“”])(?:та|і|й|and|or|и)(?=$|[\s,;:|•·'"«»„“”])/gi, ' ')
        .replace(/[\s,;:.|•·'"«»„“”]+/g, ' ')
        .trim();

    if (residual !== '') return [];

    return options.filter((opt) => {
        const norm = normalizeForCompare(opt);
        if (!matchedNorms.has(norm)) return false;
        matchedNorms.delete(norm);
        return true;
    });
}

export function matchPairToRow(pairStr, rowLabels) {
    const cleaned = clean(pairStr);
    if (!cleaned || !Array.isArray(rowLabels) || !rowLabels.length) return null;

    const normPair = normalizeForCompare(cleaned);
    const sortedRows = [...rowLabels].sort(
        (a, b) => normalizeForCompare(b).length - normalizeForCompare(a).length
    );

    for (const rowLabel of sortedRows) {
        const normRow = normalizeForCompare(rowLabel);
        if (!normRow || !normPair.startsWith(normRow)) continue;

        const restRaw = cleaned.slice(rowLabel.length);
        const arrowMatch = restRaw.match(/^\s*(?:→|->)\s*(.+)$/);
        if (arrowMatch) {
            return {
                rowLabel,
                answerText: clean(arrowMatch[1])
            };
        }

        // Запасний варіант, якщо рядок мав нормалізований дефіс/пробіли різної довжини
        const normRest = normPair.slice(normRow.length);
        const normArrowMatch = normRest.match(/^\s*(?:→|->)\s*(.+)$/);
        if (normArrowMatch) {
            const origArrowIdx = cleaned.search(/\s*(?:→|->)\s*/);
            if (origArrowIdx !== -1) {
                const origMatch = cleaned.slice(origArrowIdx).match(/^\s*(?:→|->)\s*(.+)$/);
                if (origMatch) {
                    return {
                        rowLabel,
                        answerText: clean(origMatch[1])
                    };
                }
            }
        }
    }

    const fallbackMatch = cleaned.match(/^(.+?)\s*(?:→|->)\s*(.+)$/);
    if (fallbackMatch) {
        const rawRow = clean(fallbackMatch[1]);
        const matchedRow = findMatchingOption(rawRow, rowLabels);
        if (matchedRow) {
            return {
                rowLabel: matchedRow,
                answerText: clean(fallbackMatch[2])
            };
        }
    }

    return null;
}

export function isDecorativeMediaElement(el) {
    if (!el || el.nodeType !== 1) return true;
    if (
        el.closest(
            '.questionflag, .specificfeedback, .answernumber, .validationerror, .moodle-helper-badge, .moodle-helper-text-hint, .moodle-helper-header-status'
        )
    ) {
        return true;
    }

    const src = (el.getAttribute('src') || el.getAttribute('data-src') || '').split('?')[0];
    if (!src) return true;

    const isQuestionMedia = /\/(?:question\/(?:answer|questiontext|subquestion|feedback)|pluginfile\.php)\//.test(src);

    if (el.classList.contains('questioncorrectnessicon')) return true;
    if (/\/theme\/image\.php\//.test(src)) return true;
    if (/\/pix\/[itf]\//.test(src) && !isQuestionMedia) return true;
    if (/(?:^|\/)(?:grade_correct|grade_incorrect|grade_partiallycorrect|unflagged|flagged)(?:\.\w+)?$/i.test(src)) {
        return true;
    }
    if (el.classList.contains('icon') && !isQuestionMedia) return true;

    return false;
}

export function extractMediaSignatures($container) {
    const root = toDomElement($container);
    if (!root) return [];

    const nodes = root.querySelectorAll('img, audio, video, source');
    const signatures = [];

    for (const el of nodes) {
        if (isDecorativeMediaElement(el)) continue;

        const src = (el.getAttribute('src') || el.getAttribute('data-src') || '').split('?')[0];
        if (!src) continue;

        const moodleMatch = src.match(/\/question\/(?:answer|questiontext|subquestion|feedback)\/\d+\/\d+\/(\d+)\/([^/]+)$/);
        if (moodleMatch) {
            signatures.push(`${moodleMatch[1]}/${moodleMatch[2]}`);
            continue;
        }

        const fileName = src.split('/').pop() || '';
        if (fileName) signatures.push(fileName);
    }

    return signatures;
}

export function extractCleanText($el, { stripPrefix = false } = {}) {
    const root = toDomElement($el);
    if (!root) return '';

    const clone = root.cloneNode(true);
    clone.querySelectorAll(NOISE_TEXT_SELECTORS).forEach((node) => node.remove());

    if (clone.querySelector('script[type^="math/tex"]')) {
        clone.querySelectorAll(MATHJAX_VISUAL_SELECTORS).forEach((node) => node.remove());
    }

    const text = clean(clone.textContent);
    return stripPrefix ? stripOptionPrefix(text) : text;
}

export function extractMatchRowLabel($cell) {
    const text = extractCleanText($cell);
    const media = extractMediaSignatures($cell);
    return [text, ...media.map((m) => `[img:${m}]`)].filter(Boolean).join(' ');
}

function getDdwtosSlotNodes(container) {
    const drops = Array.from(container.querySelectorAll('span.drop')).filter(
        (el) => !el.classList.contains('draghome') && !el.closest('.answercontainer')
    );
    if (drops.length) return drops;

    return Array.from(container.querySelectorAll('span')).filter((el) => {
        if (el.classList.contains('draghome') || el.classList.contains('placed')) return false;
        if (el.closest('.answercontainer')) return false;
        return /\bplace\d+\b/.test(el.className || '');
    });
}

export function extractQuestionTextAndMedia($block, qType = 'unknown') {
    const blockEl = toDomElement($block);
    const qtextEl = blockEl?.querySelector('.qtext');
    if (!qtextEl) return { questionText: '', qMedia: [] };

    const qMedia = extractMediaSignatures(qtextEl);
    const clone = qtextEl.cloneNode(true);

    if (qType === 'gapselect') {
        const controlSpans = Array.from(clone.querySelectorAll('span.control')).filter(
            (el) => el.querySelector('select')
        );
        const targets = controlSpans.length
            ? controlSpans
            : Array.from(clone.querySelectorAll('select'));

        targets.forEach((el, idx) => {
            el.replaceWith(document.createTextNode(` [${idx + 1}] `));
        });
    } else if (qType === 'ddwtos') {
        clone.querySelectorAll('.answercontainer, .draghome.placed, span.placed').forEach((el) => {
            if (!el.classList.contains('drop')) el.remove();
        });
        const slots = getDdwtosSlotNodes(clone);
        slots.forEach((el, idx) => {
            el.replaceWith(document.createTextNode(` [${idx + 1}] `));
        });
    }

    const questionText = extractCleanText(clone);
    return { questionText, qMedia };
}

export function extractOptionData(rowEl) {
    const el = toDomElement(rowEl);
    if (!el) return null;

    const inputEl = el.querySelector('input[type="radio"], input[type="checkbox"]');
    if (!inputEl) return null;

    const textEl =
        el.querySelector('.flex-fill') ||
        el.querySelector('label') ||
        el;

    const hasAnswerNumber = Boolean(el.querySelector('.answernumber'));
    const rawText = extractCleanText(textEl, { stripPrefix: !hasAnswerNumber });

    let ansMedia = extractMediaSignatures(textEl);
    if (!ansMedia.length && textEl !== el) {
        const rowClone = el.cloneNode(true);
        rowClone
            .querySelectorAll('.specificfeedback, .questionflag, .moodle-helper-badge, .moodle-helper-text-hint, .answernumber')
            .forEach((node) => node.remove());
        ansMedia = extractMediaSignatures(rowClone);
    }

    const fullOption = [rawText, ...ansMedia.map((m) => `[img:${m}]`)]
        .filter(Boolean)
        .join(' ');

    return {
        inputEl,
        inputType: (inputEl.getAttribute('type') || '').toLowerCase(),
        isChecked: Boolean(inputEl.checked),
        rawText,
        media: ansMedia,
        fullOption
    };
}

export function extractCorrectnessFromElement(targetEl) {
    const el = toDomElement(targetEl);
    if (!el) return null;

    if (el.classList.contains('partiallycorrect')) return 'partial';
    if (el.classList.contains('incorrect')) return 'wrong';
    if (el.classList.contains('correct')) return 'correct';

    const iconNodes = Array.from(
        el.querySelectorAll('img.questioncorrectnessicon, img.icon, i.icon, i[class*="fa-"]')
    );

    // Для gapselect іконка інколи лежить одразу після span.control
    if (!iconNodes.length && el.nextElementSibling) {
        const sib = el.nextElementSibling;
        if (sib.matches?.('img.questioncorrectnessicon, img.icon, i.icon, i[class*="fa-"]')) {
            iconNodes.push(sib);
        }
    }

    for (const icon of iconNodes) {
        const cls = icon.className?.toString?.() || '';
        const src = (icon.getAttribute('src') || '').toLowerCase();
        const title = (
            icon.getAttribute('title') ||
            icon.getAttribute('alt') ||
            icon.getAttribute('aria-label') ||
            ''
        ).toLowerCase();

        if (
            src.includes('grade_partiallycorrect') ||
            /\bpartiallycorrect\b/.test(cls)
        ) {
            return 'partial';
        }
        if (
            src.includes('grade_incorrect') ||
            /\b(?:incorrect|fa-times|fa-remove|fa-close|fa-xmark|fa-circle-xmark)\b/.test(cls) ||
            /неправильн|incorrect/.test(title)
        ) {
            return 'wrong';
        }
        if (
            src.includes('grade_correct') ||
            /\b(?:correct|fa-check|fa-circle-check)\b/.test(cls) ||
            (/правильн|correct/.test(title) && !/неправильн|incorrect/.test(title))
        ) {
            return 'correct';
        }
    }

    return null;
}

export function extractTestId() {
    const urlParams = new URLSearchParams(window.location.search);

    const cmid = urlParams.get('cmid');
    if (cmid) return cmid;

    if (window.location.pathname.includes('/mod/quiz/view.php')) {
        const id = urlParams.get('id');
        if (id) return id;
    }

    const quizLink = document.querySelector('a[href*="/mod/quiz/view.php?id="]');
    if (quizLink) {
        const match = quizLink.href.match(/[?&]id=(\d+)/);
        if (match) return match[1];
    }

    const bodyMatch = document.body.className.match(/\bcmid-(\d+)\b/);
    if (bodyMatch) return bodyMatch[1];

    return null;
}

export const extractQuestionId = ($block) => {
    const blockEl = toDomElement($block);
    if (!blockEl) return null;

    const flagInput = blockEl.querySelector('.questionflagpostdata');
    const flagData = flagInput?.value || '';
    const flagMatch = flagData.match(/qid=(\d+)/);
    if (flagMatch) return flagMatch[1];

    const dataQidEl = blockEl.matches('[data-qid]') ? blockEl : blockEl.querySelector('[data-qid]');
    const dataQid = dataQidEl?.getAttribute('data-qid');
    if (dataQid && /^\d+$/.test(dataQid)) return dataQid;

    const editLink = blockEl.querySelector('a[href*="/question/"][href*="question.php"]');
    if (editLink) {
        const idMatch = (editLink.getAttribute('href') || '').match(/[?&]id=(\d+)/);
        if (idMatch) return idMatch[1];
    }

    const mediaNodes = blockEl.querySelectorAll('.qtext img, .qtext source');
    for (const node of mediaNodes) {
        const urlMatch = (node.getAttribute('src') || '').match(
            /\/questiontext\/\d+\/\d+\/(\d+)\//
        );
        if (urlMatch) return urlMatch[1];
    }

    return null;
};

export function extractMoodleIdentity() {
    const siteUrl = window.location.origin;
    let userId = null;

    const userMenuEl = document.querySelector('[data-userid]');
    if (userMenuEl?.dataset?.userid) {
        userId = String(userMenuEl.dataset.userid);
    }

    if (!userId) {
        const profileLink = document.querySelector('a[href*="/user/profile.php?id="], a[href*="/user/view.php?id="]');
        if (profileLink) {
            try {
                const url = new URL(profileLink.href, siteUrl);
                const id = url.searchParams.get('id');
                if (id) userId = String(id);
            } catch {}
        }
    }

    if (!userId) {
        const match = document.body.className.match(/\buserid-(\d+)\b/);
        if (match) userId = match[1];
    }

    const userNameEl = document.querySelector('.userbutton .usertext, #user-menu-toggle .usertext');
    const userName = userNameEl ? clean(userNameEl.textContent) : null;

    return { siteUrl, userId, userName };
}