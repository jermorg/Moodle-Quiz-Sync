import {
    clean,
    normalizeForCompare,
    answersMatch,
    buildQuestionFingerprint,
    detectTrueFalseCanonical
} from '../shared/utils.js';

const STORAGE_KEY = 'quizDatabase';

export function resolveEntryKey(item) {
    if (item.key) return item.key;
    if (item.qid) return `qid:${item.qid}`;
    return `fp:${buildQuestionFingerprint(item.question, item.media, item.answers)}`;
}

export async function getDatabase() {
    const data = await chrome.storage.local.get(STORAGE_KEY);
    return data[STORAGE_KEY] || {};
}

export async function clearDatabase() {
    await chrome.storage.local.set({ [STORAGE_KEY]: {} });
}

function makeQuestionMediaKey(questionText, media = []) {
    const normQ = normalizeForCompare(questionText);
    const mediaPart = Array.isArray(media) ? [...media].sort().join(',') : '';
    return `${normQ}::${mediaPart}`;
}

function sameOptionSet(listA, listB, qType = null) {
    if (!Array.isArray(listA) || !Array.isArray(listB)) return false;
    if (listA.length !== listB.length) return false;
    if (!listA.length) return true;

    const toKey = (opt) => {
        if (qType === 'truefalse') {
            return detectTrueFalseCanonical(opt) || normalizeForCompare(opt);
        }
        return normalizeForCompare(opt);
    };

    const a = listA.map(toKey).sort();
    const b = listB.map(toKey).sort();
    return a.every((val, idx) => val === b[idx]);
}

function haveEquivalentAnswers(entries) {
    if (entries.length <= 1) return true;
    const base = entries[0];
    const qType = base.type !== 'unknown' ? base.type : null;
    const baseCorrect = Array.isArray(base.correct_answers) ? base.correct_answers : [];
    const baseWrong = Array.isArray(base.wrong_answers) ? base.wrong_answers : [];

    return entries.slice(1).every((entry) =>
        sameOptionSet(baseCorrect, entry.correct_answers || [], qType) &&
        sameOptionSet(baseWrong, entry.wrong_answers || [], qType)
    );
}

export function buildQuestionIndex(db) {
    const byFingerprint = new Map();
    const byQuestionMedia = new Map();

    if (!db || typeof db !== 'object') {
        return { byFingerprint, byQuestionMedia };
    }

    for (const entry of Object.values(db)) {
        if (!entry) continue;

        if (entry.fingerprint) {
            if (!byFingerprint.has(entry.fingerprint)) {
                byFingerprint.set(entry.fingerprint, []);
            }
            byFingerprint.get(entry.fingerprint).push(entry);
        }

        const qmKey = makeQuestionMediaKey(entry.question, entry.media);
        if (qmKey !== '::') {
            if (!byQuestionMedia.has(qmKey)) {
                byQuestionMedia.set(qmKey, []);
            }
            byQuestionMedia.get(qmKey).push(entry);
        }
    }

    return { byFingerprint, byQuestionMedia };
}

export function lookupQuestion(db, qid, fingerprint, fallbackCtx = null, index = null) {
    if (!db) return null;

    // 1. Точний ключ qid
    if (qid && db[`qid:${qid}`]) {
        return db[`qid:${qid}`];
    }

    // 2. Точний ключ fp
    if (fingerprint && db[`fp:${fingerprint}`]) {
        return db[`fp:${fingerprint}`];
    }

    // 3. Пошук за збереженим полем fingerprint (для копій питань із новим qid)
    if (fingerprint) {
        const fpMatches = index?.byFingerprint
            ? (index.byFingerprint.get(fingerprint) || [])
            : Object.values(db).filter((entry) => entry?.fingerprint === fingerprint);

        if (fpMatches.length === 1) return fpMatches[0];
        if (fpMatches.length > 1 && haveEquivalentAnswers(fpMatches)) return fpMatches[0];
    }

    // 4. М'який fallback: однаковий текст + медіа + набір варіантів
    if (fallbackCtx && (fallbackCtx.questionText || fallbackCtx.qMedia?.length)) {
        const qText = clean(fallbackCtx.questionText);
        const qMedia = Array.isArray(fallbackCtx.qMedia) ? fallbackCtx.qMedia : [];
        const currentOptions = Array.isArray(fallbackCtx.currentOptions) ? fallbackCtx.currentOptions : [];
        const qType = fallbackCtx.qType && fallbackCtx.qType !== 'unknown' ? fallbackCtx.qType : null;

        if (qText.length >= 10 || qMedia.length > 0) {
            const qmKey = makeQuestionMediaKey(qText, qMedia);
            const candidates = index?.byQuestionMedia
                ? (index.byQuestionMedia.get(qmKey) || [])
                : Object.values(db).filter(
                    (entry) => entry && makeQuestionMediaKey(entry.question, entry.media) === qmKey
                );

            if (candidates.length > 0) {
                const strictMatches = candidates.filter((entry) => {
                    const effectiveType = qType || (entry.type !== 'unknown' ? entry.type : null);
                    const entryAnswers = Array.isArray(entry.answers) ? entry.answers : [];
                    if (!entryAnswers.length && !currentOptions.length) return true;
                    if (!entryAnswers.length || !currentOptions.length) return false;
                    return sameOptionSet(entryAnswers, currentOptions, effectiveType);
                });

                if (strictMatches.length === 1) return strictMatches[0];
                if (strictMatches.length > 1 && haveEquivalentAnswers(strictMatches)) {
                    return strictMatches[0];
                }

                // Якщо в БД answers порожній, беремо лише однозначно довгий текст питання
                if (
                    !strictMatches.length &&
                    candidates.length === 1 &&
                    (!candidates[0].answers || !candidates[0].answers.length) &&
                    qText.length >= 25
                ) {
                    return candidates[0];
                }
            }
        }
    }

    return null;
}

export async function findQuestionEntry(qid, fingerprint, fallbackCtx = null) {
    const db = await getDatabase();
    return lookupQuestion(db, qid, fingerprint, fallbackCtx);
}

function mergeItemsIntoMap(db, items) {
    const list = Array.isArray(items) ? items : [items];
    let addedCount = 0;
    let updatedCount = 0;

    for (const item of list) {
        const key = resolveEntryKey(item);
        if (!key) continue;

        if (!db[key]) {
            db[key] = {
                key,
                qid: item.qid || null,
                fingerprint: item.fingerprint || null,
                type: item.type || 'unknown',
                question: clean(item.question),
                media: Array.isArray(item.media) ? item.media : [],
                answers: Array.isArray(item.answers) ? item.answers.map(clean).filter(Boolean) : [],
                correct_answers: [],
                wrong_answers: []
            };
            addedCount++;
        } else {
            updatedCount++;
        }

        const entry = db[key];

        // Оновлюємо порожні або застарілі метадані запису
        if (!entry.qid && item.qid) entry.qid = item.qid;
        if (!entry.fingerprint && item.fingerprint) entry.fingerprint = item.fingerprint;
        if ((!entry.type || entry.type === 'unknown') && item.type && item.type !== 'unknown') {
            entry.type = item.type;
        }
        if (!entry.question && item.question) entry.question = clean(item.question);
        if ((!Array.isArray(entry.media) || !entry.media.length) && Array.isArray(item.media) && item.media.length) {
            entry.media = item.media;
        }
        if ((!Array.isArray(entry.answers) || !entry.answers.length) && Array.isArray(item.answers) && item.answers.length) {
            entry.answers = item.answers.map(clean).filter(Boolean);
        }

        if (!Array.isArray(entry.correct_answers)) entry.correct_answers = [];
        if (!Array.isArray(entry.wrong_answers)) entry.wrong_answers = [];

        const qType = entry.type && entry.type !== 'unknown' ? entry.type : (item.type || null);

        const incomingCorrects = Array.isArray(item.correct_answers)
            ? item.correct_answers
            : (item.correct_answer ? [item.correct_answer] : []);

        for (const c of incomingCorrects) {
            const cleanC = clean(c);
            if (!cleanC) continue;

            const alreadyExists = entry.correct_answers.some((existing) =>
                answersMatch(existing, cleanC, { qType })
            );
            if (!alreadyExists) {
                entry.correct_answers.push(cleanC);
            }

            // Правильна відповідь завжди витісняє відповідну неправильну
            entry.wrong_answers = entry.wrong_answers.filter(
                (w) => !answersMatch(w, cleanC, { qType })
            );
        }

        // Важливо: НЕ записуємо user_selected у wrong_answers, якщо правильність не доведена
        const incomingWrongs = Array.isArray(item.wrong_answers) ? item.wrong_answers : [];

        for (const w of incomingWrongs) {
            const cleanW = clean(w);
            if (!cleanW) continue;

            const isKnownCorrect = entry.correct_answers.some((c) =>
                answersMatch(c, cleanW, { qType })
            );
            const isKnownWrong = entry.wrong_answers.some((existing) =>
                answersMatch(existing, cleanW, { qType })
            );

            if (!isKnownCorrect && !isKnownWrong) {
                entry.wrong_answers.push(cleanW);
            }
        }
    }

    return { addedCount, updatedCount };
}

export async function addQuestionsToDatabase(items) {
    const list = Array.isArray(items) ? items : [items];
    if (!list.length) return { total: 0, addedCount: 0, updatedCount: 0 };

    const db = await getDatabase();
    const { addedCount, updatedCount } = mergeItemsIntoMap(db, list);

    await chrome.storage.local.set({ [STORAGE_KEY]: db });
    return { total: Object.keys(db).length, addedCount, updatedCount };
}

export async function replaceDatabase(items) {
    const freshDb = {};
    const { addedCount } = mergeItemsIntoMap(freshDb, items || []);
    await chrome.storage.local.set({ [STORAGE_KEY]: freshDb });
    return { total: Object.keys(freshDb).length, addedCount, updatedCount: 0 };
}