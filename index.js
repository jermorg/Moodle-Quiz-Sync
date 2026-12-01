require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const app = express();
const PORT = process.env.PORT || 3000;
const API_TOKEN = process.env.API_TOKEN;

if (!API_TOKEN) {
    console.error('CRITICAL: Змінна середовища API_TOKEN не задана!');
    process.exit(1);
}

const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, 'quiz.db'));

db.exec(`
    PRAGMA journal_mode = WAL;

    CREATE TABLE IF NOT EXISTS questions (
        key TEXT PRIMARY KEY,
        qid TEXT,
        fingerprint TEXT,
        type TEXT,
        question TEXT,
        media TEXT,
        answers TEXT,
        correct_answers TEXT,
        wrong_answers TEXT,
        updated_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS test_questions (
        test_id TEXT NOT NULL,
        question_key TEXT NOT NULL,
        PRIMARY KEY (test_id, question_key)
    );

    CREATE TABLE IF NOT EXISTS courses (
        course_id TEXT PRIMARY KEY,
        name TEXT,
        updated_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS tests_meta (
        test_id TEXT PRIMARY KEY,
        course_id TEXT,
        name TEXT,
        updated_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS user_progress (
        site_url TEXT NOT NULL,
        user_id TEXT NOT NULL,
        test_id TEXT NOT NULL,
        earned REAL,
        max REAL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (site_url, user_id, test_id)
    );

    CREATE INDEX IF NOT EXISTS idx_questions_updated_at ON questions(updated_at);
    CREATE INDEX IF NOT EXISTS idx_tests_meta_course_id ON tests_meta(course_id);
    CREATE INDEX IF NOT EXISTS idx_user_progress_profile ON user_progress(site_url, user_id);

    CREATE VIEW IF NOT EXISTS v_courses_overview AS
    SELECT
        c.course_id,
        c.name AS course_name,
        COUNT(DISTINCT tm.test_id) AS tests_count,
        datetime(c.updated_at / 1000, 'unixepoch', 'localtime') AS updated_local
    FROM courses c
    LEFT JOIN tests_meta tm ON tm.course_id = c.course_id
    GROUP BY c.course_id;

    CREATE VIEW IF NOT EXISTS v_tests_overview AS
    WITH all_test_ids AS (
        SELECT DISTINCT test_id FROM test_questions
        UNION
        SELECT test_id FROM tests_meta
    ),
    q_stats AS (
        SELECT
            tq.test_id,
            COUNT(tq.question_key) AS total_questions,
            SUM(
                CASE
                    WHEN q.correct_answers IS NOT NULL AND q.correct_answers != '[]'
                    THEN 1
                    ELSE 0
                END
            ) AS solved_questions
        FROM test_questions tq
        LEFT JOIN questions q ON q.key = tq.question_key
        GROUP BY tq.test_id
    )
    SELECT
        a.test_id,
        c.name AS course_name,
        tm.name AS test_name,
        COALESCE(qs.total_questions, 0) AS total_questions,
        COALESCE(qs.solved_questions, 0) AS solved_questions,
        datetime(tm.updated_at / 1000, 'unixepoch', 'localtime') AS updated_local
    FROM all_test_ids a
    LEFT JOIN q_stats qs ON qs.test_id = a.test_id
    LEFT JOIN tests_meta tm ON tm.test_id = a.test_id
    LEFT JOIN courses c ON c.course_id = tm.course_id;

    CREATE VIEW IF NOT EXISTS v_user_progress_overview AS
    SELECT
        up.site_url,
        up.user_id,
        up.test_id,
        c.name AS course_name,
        tm.name AS test_name,
        up.earned,
        up.max,
        datetime(up.updated_at / 1000, 'unixepoch', 'localtime') AS updated_local
    FROM user_progress up
    LEFT JOIN tests_meta tm ON tm.test_id = up.test_id
    LEFT JOIN courses c ON c.course_id = tm.course_id;
`);

const getTestsFullStmt = db.prepare(`
    WITH all_test_ids AS (
        SELECT DISTINCT test_id FROM test_questions
        UNION
        SELECT test_id FROM tests_meta
    ),
    q_stats AS (
        SELECT
            tq.test_id,
            COUNT(tq.question_key) AS total,
            SUM(
                CASE
                    WHEN q.correct_answers IS NOT NULL AND q.correct_answers != '[]'
                    THEN 1
                    ELSE 0
                END
            ) AS solved
        FROM test_questions tq
        LEFT JOIN questions q ON q.key = tq.question_key
        GROUP BY tq.test_id
    )
    SELECT
        a.test_id,
        COALESCE(qs.total, 0) AS total,
        COALESCE(qs.solved, 0) AS solved,
        tm.name AS test_name,
        tm.course_id,
        c.name AS course_name
    FROM all_test_ids a
    LEFT JOIN q_stats qs ON qs.test_id = a.test_id
    LEFT JOIN tests_meta tm ON tm.test_id = a.test_id
    LEFT JOIN courses c ON c.course_id = tm.course_id
`);

const getCoursesStmt = db.prepare(`
    SELECT course_id, name, updated_at FROM courses
`);

const getCourseNameByIdStmt = db.prepare(`
    SELECT name FROM courses WHERE course_id = ?
`);

const upsertCourseStmt = db.prepare(`
    INSERT INTO courses (course_id, name, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(course_id) DO UPDATE SET
        name = COALESCE(NULLIF(excluded.name, ''), courses.name),
        updated_at = excluded.updated_at
`);

const upsertTestMetaStmt = db.prepare(`
    INSERT INTO tests_meta (test_id, course_id, name, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(test_id) DO UPDATE SET
        course_id = COALESCE(NULLIF(excluded.course_id, ''), tests_meta.course_id),
        name = COALESCE(NULLIF(excluded.name, ''), tests_meta.name),
        updated_at = excluded.updated_at
`);

const upsertUserProgressStmt = db.prepare(`
    INSERT INTO user_progress (site_url, user_id, test_id, earned, max, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(site_url, user_id, test_id) DO UPDATE SET
        earned = CASE
            WHEN excluded.earned IS NOT NULL AND (user_progress.earned IS NULL OR excluded.earned > user_progress.earned)
            THEN excluded.earned
            ELSE user_progress.earned
        END,
        max = CASE
            WHEN excluded.earned IS NOT NULL AND (user_progress.earned IS NULL OR excluded.earned > user_progress.earned)
            THEN COALESCE(excluded.max, user_progress.max)
            ELSE COALESCE(user_progress.max, excluded.max)
        END,
        updated_at = MAX(user_progress.updated_at, excluded.updated_at)
`);

const deleteUserProgressStmt = db.prepare(`
    DELETE FROM user_progress
    WHERE site_url = ? AND user_id = ? AND test_id = ?
`);

const getUserProgressStmt = db.prepare(`
    SELECT test_id, earned, max, updated_at
    FROM user_progress
    WHERE site_url = ? AND user_id = ?
`);

function normalizeLabel(str) {
    if (!str) return null;
    const cleaned = String(str)
        .replace(/\s+\)/g, ')')
        .replace(/\(\s+/g, '(')
        .replace(/\s+/g, ' ')
        .trim();
    return cleaned || null;
}

function normalizeScoreValue(val) {
    if (val === null || val === undefined || val === '') return null;
    const num = Number(val);
    return Number.isFinite(num) ? num : null;
}

function saveUserTestProgress(siteUrl, userId, testId, resultObj = null, fallbackTime = Date.now()) {
    const cleanSite = siteUrl ? String(siteUrl).trim().replace(/\/+$/, '') : null;
    const cleanUser = userId ? String(userId).trim() : null;
    const cleanTest = testId ? String(testId).trim() : null;
    if (!cleanSite || !cleanUser || !cleanTest) return;

    const earned = normalizeScoreValue(resultObj?.earned);
    const max = normalizeScoreValue(resultObj?.max);
    const updatedAt = Number(resultObj?.updatedAt) || fallbackTime;

    upsertUserProgressStmt.run(cleanSite, cleanUser, cleanTest, earned, max, updatedAt);
}

function removeUserTestProgress(siteUrl, userId, testId) {
    const cleanSite = siteUrl ? String(siteUrl).trim().replace(/\/+$/, '') : null;
    const cleanUser = userId ? String(userId).trim() : null;
    const cleanTest = testId ? String(testId).trim() : null;
    if (!cleanSite || !cleanUser || !cleanTest) return;

    deleteUserProgressStmt.run(cleanSite, cleanUser, cleanTest);
}

function buildUserProgressMap(siteUrl, userId) {
    const cleanSite = siteUrl ? String(siteUrl).trim().replace(/\/+$/, '') : null;
    const cleanUser = userId ? String(userId).trim() : null;
    if (!cleanSite || !cleanUser) return {};

    const rows = getUserProgressStmt.all(cleanSite, cleanUser);
    const completedTests = {};
    for (const row of rows) {
        completedTests[row.test_id] = {
            earned: row.earned !== null ? Number(row.earned) : null,
            max: row.max !== null ? Number(row.max) : null,
            updatedAt: Number(row.updated_at) || Date.now()
        };
    }
    return completedTests;
}

function saveMetadata({ courseId, courseName, tests }, now = Date.now()) {
    const cleanCourseId = courseId ? String(courseId).trim() : null;
    const cleanCourseName = normalizeLabel(courseName);

    if (cleanCourseId) {
        upsertCourseStmt.run(cleanCourseId, cleanCourseName, now);
    }

    if (Array.isArray(tests)) {
        for (const t of tests) {
            const cleanTestId = t?.testId ? String(t.testId).trim() : null;
            if (!cleanTestId) continue;

            const itemCourseId = t?.courseId ? String(t.courseId).trim() : cleanCourseId;
            const knownCourseName = cleanCourseName
                || (itemCourseId ? getCourseNameByIdStmt.get(itemCourseId)?.name : null);

            let cleanTestName = normalizeLabel(t?.testName);
            if (cleanTestName && knownCourseName && cleanTestName === knownCourseName) {
                cleanTestName = null;
            }

            upsertTestMetaStmt.run(cleanTestId, itemCourseId, cleanTestName, now);
        }
    }
}

function buildTestsMap() {
    const rows = getTestsFullStmt.all();
    const testsMap = {};
    for (const row of rows) {
        testsMap[row.test_id] = {
            total: Number(row.total) || 0,
            solved: Number(row.solved) || 0,
            name: row.test_name || null,
            courseId: row.course_id || null,
            courseName: row.course_name || null
        };
    }
    return testsMap;
}

function buildCoursesMap() {
    const rows = getCoursesStmt.all();
    const coursesMap = {};
    for (const row of rows) {
        coursesMap[row.course_id] = {
            id: row.course_id,
            name: row.name || `Курс #${row.course_id}`
        };
    }
    return coursesMap;
}

app.use(cors());
app.use(express.json({ limit: '5mb' }));

function authMiddleware(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';

    if (token !== API_TOKEN) {
        return res.status(403).json({ error: 'Invalid or missing token' });
    }
    next();
}

app.get('/api/ping', authMiddleware, (req, res) => {
    const row = db.prepare('SELECT COUNT(*) as total FROM questions').get();
    const testsRow = db.prepare(`
        SELECT COUNT(*) as total FROM (
            SELECT DISTINCT test_id FROM test_questions
            UNION
            SELECT test_id FROM tests_meta
        )
    `).get();

    res.json({
        status: 'ok',
        totalQuestions: row.total,
        totalTests: testsRow.total
    });
});

app.get('/api/db', authMiddleware, (req, res) => {
    const since = Number(req.query.since) || 0;
    const rows = db.prepare('SELECT * FROM questions WHERE updated_at > ?').all(since);

    const formatted = rows.map((r) => ({
        key: r.key,
        qid: r.qid,
        fingerprint: r.fingerprint,
        type: r.type,
        question: r.question,
        media: JSON.parse(r.media || '[]'),
        answers: JSON.parse(r.answers || '[]'),
        correct_answers: JSON.parse(r.correct_answers || '[]'),
        wrong_answers: JSON.parse(r.wrong_answers || '[]'),
        updated_at: r.updated_at
    }));

    res.json({
        serverTime: Date.now(),
        items: formatted,
        tests: buildTestsMap(),
        courses: buildCoursesMap()
    });
});

app.post('/api/profile/sync', authMiddleware, (req, res) => {
    const siteUrl = req.body?.siteUrl ? String(req.body.siteUrl).trim().replace(/\/+$/, '') : null;
    const userId = req.body?.userId ? String(req.body.userId).trim() : null;
    const completedTests = req.body?.completedTests;
    const removedTests = req.body?.removedTests;

    if (!siteUrl || !userId) {
        return res.status(400).json({ error: 'Missing siteUrl or userId' });
    }

    const now = Date.now();

    db.exec('BEGIN TRANSACTION');
    try {
        if (Array.isArray(removedTests)) {
            for (const testId of removedTests) {
                removeUserTestProgress(siteUrl, userId, testId);
            }
        }
        if (completedTests && typeof completedTests === 'object') {
            for (const [testId, info] of Object.entries(completedTests)) {
                if (!info || typeof info !== 'object') continue;
                saveUserTestProgress(siteUrl, userId, testId, info, now);
            }
        }
        db.exec('COMMIT');
    } catch (err) {
        db.exec('ROLLBACK');
        return res.status(500).json({ error: err.message });
    }

    res.json({
        status: 'ok',
        completedTests: buildUserProgressMap(siteUrl, userId)
    });
});

app.post('/api/meta', authMiddleware, (req, res) => {
    const { courseId, courseName, tests } = req.body || {};

    if (!courseId && (!Array.isArray(tests) || !tests.length)) {
        return res.status(400).json({ error: 'Missing courseId or tests array' });
    }

    db.exec('BEGIN TRANSACTION');
    try {
        saveMetadata({ courseId, courseName, tests }, Date.now());
        db.exec('COMMIT');
    } catch (err) {
        db.exec('ROLLBACK');
        return res.status(500).json({ error: err.message });
    }

    res.json({
        status: 'ok',
        tests: buildTestsMap(),
        courses: buildCoursesMap()
    });
});

app.post('/api/sync', authMiddleware, (req, res) => {
    const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
    const payloadTestId = req.body?.testId ? String(req.body.testId) : null;
    const payloadTestName = req.body?.testName ? String(req.body.testName) : null;
    const payloadCourseId = req.body?.courseId ? String(req.body.courseId) : null;
    const payloadCourseName = req.body?.courseName ? String(req.body.courseName) : null;
    const payloadSiteUrl = req.body?.siteUrl ? String(req.body.siteUrl).trim().replace(/\/+$/, '') : null;
    const payloadUserId = req.body?.userId ? String(req.body.userId).trim() : null;
    const payloadPersonalResult = req.body?.personalResult || null;

    const now = Date.now();

    if (!incoming.length) {
        db.exec('BEGIN TRANSACTION');
        try {
            if (payloadTestId || payloadCourseId) {
                saveMetadata({
                    courseId: payloadCourseId,
                    courseName: payloadCourseName,
                    tests: payloadTestId ? [{ testId: payloadTestId, testName: payloadTestName }] : []
                }, now);
            }
            if (payloadSiteUrl && payloadUserId && payloadTestId) {
                saveUserTestProgress(payloadSiteUrl, payloadUserId, payloadTestId, payloadPersonalResult, now);
            }
            db.exec('COMMIT');
        } catch (err) {
            db.exec('ROLLBACK');
            return res.status(500).json({ error: err.message });
        }

        const response = {
            status: 'ok',
            merged: 0,
            tests: buildTestsMap(),
            courses: buildCoursesMap()
        };
        if (payloadSiteUrl && payloadUserId) {
            response.completedTests = buildUserProgressMap(payloadSiteUrl, payloadUserId);
        }
        return res.json(response);
    }

    const selectStmt = db.prepare('SELECT * FROM questions WHERE key = ?');
    const upsertStmt = db.prepare(`
        INSERT INTO questions (key, qid, fingerprint, type, question, media, answers, correct_answers, wrong_answers, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET
        correct_answers = excluded.correct_answers,
        wrong_answers = excluded.wrong_answers,
        updated_at = excluded.updated_at
    `);
    const insertTestLinkStmt = db.prepare(`
        INSERT OR IGNORE INTO test_questions (test_id, question_key) VALUES (?, ?)
    `);

    let mergedCount = 0;

    db.exec('BEGIN TRANSACTION');
    try {
        saveMetadata({
            courseId: payloadCourseId,
            courseName: payloadCourseName,
            tests: payloadTestId ? [{ testId: payloadTestId, testName: payloadTestName }] : []
        }, now);

        if (payloadSiteUrl && payloadUserId && payloadTestId) {
            saveUserTestProgress(payloadSiteUrl, payloadUserId, payloadTestId, payloadPersonalResult, now);
        }

        for (const item of incoming) {
            if (!item.key) continue;

            const existing = selectStmt.get(item.key);
            const correctSet = new Set(existing ? JSON.parse(existing.correct_answers) : []);
            const wrongSet = new Set(existing ? JSON.parse(existing.wrong_answers) : []);

            (item.correct_answers || []).forEach((c) => {
                if (c) {
                    correctSet.add(c);
                    wrongSet.delete(c);
                }
            });

            (item.wrong_answers || []).forEach((w) => {
                if (w && !correctSet.has(w)) {
                    wrongSet.add(w);
                }
            });

            upsertStmt.run(
                item.key,
                item.qid || existing?.qid || null,
                item.fingerprint || existing?.fingerprint || null,
                item.type || existing?.type || 'unknown',
                item.question || existing?.question || '',
                JSON.stringify(item.media || (existing ? JSON.parse(existing.media) : [])),
                JSON.stringify(item.answers || (existing ? JSON.parse(existing.answers) : [])),
                JSON.stringify(Array.from(correctSet)),
                JSON.stringify(Array.from(wrongSet)),
                now
            );

            const linkTestId = item.testId ? String(item.testId) : payloadTestId;
            if (linkTestId) {
                insertTestLinkStmt.run(linkTestId, item.key);
                if (item.testName || item.courseId) {
                    saveMetadata({
                        courseId: item.courseId || payloadCourseId,
                        courseName: item.courseName || payloadCourseName,
                        tests: [{ testId: linkTestId, testName: item.testName || payloadTestName }]
                    }, now);
                }
            }

            mergedCount++;
        }
        db.exec('COMMIT');
    } catch (err) {
        db.exec('ROLLBACK');
        return res.status(500).json({ error: err.message });
    }

    const totalRow = db.prepare('SELECT COUNT(*) as total FROM questions').get();
    const response = {
        status: 'ok',
        merged: mergedCount,
        total: totalRow.total,
        tests: buildTestsMap(),
        courses: buildCoursesMap()
    };

    if (payloadSiteUrl && payloadUserId) {
        response.completedTests = buildUserProgressMap(payloadSiteUrl, payloadUserId);
    }

    res.json(response);
});

app.listen(PORT, () => {
    console.log(`Moodle Sync API (CommonJS) listening on port ${PORT}`);
});