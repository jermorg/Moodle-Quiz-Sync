require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

const app = express();
const PORT = process.env.PORT || 3000;

const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const DB_PATH = path.join(dataDir, 'quiz.db');
const TOKENS_FILE = process.env.TOKENS_FILE
    ? path.resolve(process.env.TOKENS_FILE)
    : path.join(dataDir, 'tokens.json');

const TOKEN_CHECK_INTERVAL_MS = 1000;

function normalizeSiteUrl(url) {
    if (!url) return null;
    const raw = String(url).trim().replace(/\/+$/, '');
    if (!raw) return null;
    try {
        const parsed = new URL(raw);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
        const pathname = parsed.pathname.replace(/\/+$/, '');
        return `${parsed.protocol}//${parsed.host}${pathname}`.toLowerCase();
    } catch {
        return raw.toLowerCase();
    }
}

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

function safeJsonParse(str, fallback) {
    if (!str) return fallback;
    try {
        return JSON.parse(str);
    } catch {
        return fallback;
    }
}

function buildFallbackTokenMap() {
    const map = new Map();
    const legacyToken = process.env.API_TOKEN ? String(process.env.API_TOKEN).trim() : '';
    const defaultSite = normalizeSiteUrl(process.env.DEFAULT_SITE_URL);

    if (legacyToken) {
        if (!defaultSite) {
            console.warn('Увага: API_TOKEN заданий, але DEFAULT_SITE_URL відсутній — резервний токен пропущено.');
        } else {
            map.set(legacyToken, { group: 'default', siteUrl: defaultSite });
        }
    }
    return map;
}

function parseTokensObject(parsed, baseMap) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Кореневий елемент tokens.json має бути JSON-об\'єктом.');
    }

    const nextMap = new Map(baseMap);
    const sites = new Set(Array.from(baseMap.values(), (v) => v.siteUrl));

    for (const [rawSite, groups] of Object.entries(parsed)) {
        const siteUrl = normalizeSiteUrl(rawSite);
        if (!siteUrl || !/^https?:\/\//.test(siteUrl)) {
            console.warn(`tokens.json: пропущено некоректний URL сайту "${rawSite}"`);
            continue;
        }
        if (!groups || typeof groups !== 'object' || Array.isArray(groups)) {
            console.warn(`tokens.json: секція для "${siteUrl}" має бути об'єктом { "група": "токен" }`);
            continue;
        }

        sites.add(siteUrl);

        for (const [rawGroup, rawToken] of Object.entries(groups)) {
            const group = String(rawGroup || '').trim() || 'unnamed';
            const token = typeof rawToken === 'string' ? rawToken.trim() : '';
            if (!token) {
                console.warn(`tokens.json: порожній токен для групи "${group}" (${siteUrl})`);
                continue;
            }

            if (nextMap.has(token)) {
                const prev = nextMap.get(token);
                if (prev.group !== 'default') {
                    console.warn(
                        `tokens.json: дублікат токена у "${group}" (${siteUrl}) перезаписує "${prev.group}" (${prev.siteUrl})`
                    );
                }
            }

            nextMap.set(token, { group, siteUrl });
        }
    }

    return { map: nextMap, sitesCount: sites.size };
}

const tokenState = {
    map: new Map(),
    signature: null,
    lastCheck: 0,
    sitesCount: 0
};

function refreshTokens(force = false) {
    const now = Date.now();
    if (!force && now - tokenState.lastCheck < TOKEN_CHECK_INTERVAL_MS) {
        return tokenState.map;
    }
    tokenState.lastCheck = now;

    let stat = null;
    try {
        stat = fs.statSync(TOKENS_FILE);
    } catch (err) {
        if (err.code !== 'ENOENT') {
            console.error(`Помилка доступу до ${TOKENS_FILE}: ${err.message}`);
            return tokenState.map;
        }
    }

    const signature = stat ? `${stat.ino}:${stat.mtimeMs}:${stat.size}` : 'MISSING';
    if (!force && signature === tokenState.signature) {
        return tokenState.map;
    }

    const fallbackMap = buildFallbackTokenMap();

    if (!stat) {
        tokenState.map = fallbackMap;
        tokenState.signature = signature;
        tokenState.sitesCount = new Set(Array.from(fallbackMap.values(), (v) => v.siteUrl)).size;
        return tokenState.map;
    }

    try {
        const raw = fs.readFileSync(TOKENS_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        const result = parseTokensObject(parsed, fallbackMap);
        tokenState.map = result.map;
        tokenState.sitesCount = result.sitesCount;
        tokenState.signature = signature;
        console.log(
            `Токени завантажено з ${TOKENS_FILE}: ${tokenState.map.size} токен(ів), ${tokenState.sitesCount} сайт(ів).`
        );
    } catch (err) {
        console.error(
            `ПОМИЛКА читання ${TOKENS_FILE} (${err.message}). Залишаю попередню конфігурацію токенів.`
        );
        // Не оновлюємо signature, якщо це перший запуск; при гарячому оновленні не спамимо щосекунди
        tokenState.signature = signature;
    }

    return tokenState.map;
}

refreshTokens(true);

const db = new DatabaseSync(DB_PATH);

db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
`);

function tableExists(tableName) {
    return Boolean(
        db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(tableName)
    );
}

function hasColumn(tableName, columnName) {
    const cols = db.prepare(`PRAGMA table_info(${tableName})`).all();
    return cols.some((col) => col.name === columnName);
}

function resolveLegacyMigrationSiteUrl() {
    const envSite = normalizeSiteUrl(
        process.env.MIGRATE_LEGACY_SITE_URL || process.env.DEFAULT_SITE_URL
    );
    if (envSite) return envSite;

    if (tableExists('user_progress')) {
        const rows = db.prepare(`
            SELECT DISTINCT LOWER(RTRIM(TRIM(site_url), '/')) AS site_url
            FROM user_progress
            WHERE site_url IS NOT NULL AND TRIM(site_url) != ''
        `).all();
        if (rows.length === 1) {
            return normalizeSiteUrl(rows[0].site_url);
        }
    }

    const tokenSites = new Set(Array.from(tokenState.map.values(), (v) => v.siteUrl));
    if (tokenSites.size === 1) {
        return Array.from(tokenSites)[0];
    }

    return null;
}

function createSchema() {
    db.exec(`
        CREATE TABLE IF NOT EXISTS questions (
            site_url TEXT NOT NULL,
            key TEXT NOT NULL,
            qid TEXT,
            fingerprint TEXT,
            type TEXT,
            question TEXT,
            media TEXT,
            answers TEXT,
            correct_answers TEXT,
            wrong_answers TEXT,
            updated_at INTEGER,
            updated_by TEXT,
            PRIMARY KEY (site_url, key)
        );

        CREATE TABLE IF NOT EXISTS test_questions (
            site_url TEXT NOT NULL,
            test_id TEXT NOT NULL,
            question_key TEXT NOT NULL,
            PRIMARY KEY (site_url, test_id, question_key)
        );

        CREATE TABLE IF NOT EXISTS courses (
            site_url TEXT NOT NULL,
            course_id TEXT NOT NULL,
            name TEXT,
            updated_at INTEGER,
            PRIMARY KEY (site_url, course_id)
        );

        CREATE TABLE IF NOT EXISTS tests_meta (
            site_url TEXT NOT NULL,
            test_id TEXT NOT NULL,
            course_id TEXT,
            name TEXT,
            updated_at INTEGER,
            PRIMARY KEY (site_url, test_id)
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

        CREATE INDEX IF NOT EXISTS idx_questions_site_updated ON questions(site_url, updated_at);
        CREATE INDEX IF NOT EXISTS idx_tests_meta_site_course ON tests_meta(site_url, course_id);

        DROP VIEW IF EXISTS v_courses_overview;
        DROP VIEW IF EXISTS v_tests_overview;
        DROP VIEW IF EXISTS v_user_progress_overview;

        CREATE VIEW v_courses_overview AS
        SELECT
            c.site_url,
            c.course_id,
            c.name AS course_name,
            COUNT(DISTINCT tm.test_id) AS tests_count,
            datetime(c.updated_at / 1000, 'unixepoch', 'localtime') AS updated_local
        FROM courses c
        LEFT JOIN tests_meta tm
            ON tm.site_url = c.site_url AND tm.course_id = c.course_id
        GROUP BY c.site_url, c.course_id;

        CREATE VIEW v_tests_overview AS
        WITH all_test_ids AS (
            SELECT DISTINCT site_url, test_id FROM test_questions
            UNION
            SELECT site_url, test_id FROM tests_meta
        ),
        q_stats AS (
            SELECT
                tq.site_url,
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
            LEFT JOIN questions q
                ON q.site_url = tq.site_url AND q.key = tq.question_key
            GROUP BY tq.site_url, tq.test_id
        )
        SELECT
            a.site_url,
            a.test_id,
            c.name AS course_name,
            tm.name AS test_name,
            COALESCE(qs.total_questions, 0) AS total_questions,
            COALESCE(qs.solved_questions, 0) AS solved_questions,
            datetime(tm.updated_at / 1000, 'unixepoch', 'localtime') AS updated_local
        FROM all_test_ids a
        LEFT JOIN q_stats qs
            ON qs.site_url = a.site_url AND qs.test_id = a.test_id
        LEFT JOIN tests_meta tm
            ON tm.site_url = a.site_url AND tm.test_id = a.test_id
        LEFT JOIN courses c
            ON c.site_url = tm.site_url AND c.course_id = tm.course_id;

        CREATE VIEW v_user_progress_overview AS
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
        LEFT JOIN tests_meta tm
            ON tm.site_url = up.site_url AND tm.test_id = up.test_id
        LEFT JOIN courses c
            ON c.site_url = tm.site_url AND c.course_id = tm.course_id;
    `);
}

function migrateLegacySchemaIfNeeded() {
    const legacyTables = ['questions', 'test_questions', 'courses', 'tests_meta']
        .filter((t) => tableExists(t) && !hasColumn(t, 'site_url'));

    if (!legacyTables.length) return;

    const migrationSiteUrl = resolveLegacyMigrationSiteUrl();
    if (!migrationSiteUrl) {
        console.error(
            'CRITICAL: Знайдено стару односайтову quiz.db, але неможливо однозначно визначити site_url для міграції.'
        );
        console.error(
            'Задайте DEFAULT_SITE_URL=https://ваш-moodle.edu.ua (або залиште один сайт у data/tokens.json) і перезапустіть сервер.'
        );
        process.exit(1);
    }

    const backupPath = path.join(dataDir, `quiz.db.pre-multisite-${Date.now()}.bak`);
    try {
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
        fs.copyFileSync(DB_PATH, backupPath);
        console.log(`Створено резервну копію старої БД: ${backupPath}`);
    } catch (err) {
        console.error(`CRITICAL: Не вдалося створити резервну копію БД перед міграцією: ${err.message}`);
        process.exit(1);
    }

    db.exec('BEGIN TRANSACTION');
    try {
        db.exec(`
            DROP VIEW IF EXISTS v_courses_overview;
            DROP VIEW IF EXISTS v_tests_overview;
            DROP VIEW IF EXISTS v_user_progress_overview;
        `);

        if (legacyTables.includes('questions')) {
            db.exec(`
                CREATE TABLE questions_new (
                    site_url TEXT NOT NULL,
                    key TEXT NOT NULL,
                    qid TEXT,
                    fingerprint TEXT,
                    type TEXT,
                    question TEXT,
                    media TEXT,
                    answers TEXT,
                    correct_answers TEXT,
                    wrong_answers TEXT,
                    updated_at INTEGER,
                    updated_by TEXT,
                    PRIMARY KEY (site_url, key)
                );
            `);
            db.prepare(`
                INSERT OR IGNORE INTO questions_new (
                    site_url, key, qid, fingerprint, type, question,
                    media, answers, correct_answers, wrong_answers, updated_at, updated_by
                )
                SELECT ?, key, qid, fingerprint, type, question,
                       media, answers, correct_answers, wrong_answers, updated_at, 'legacy'
                FROM questions
                WHERE key IS NOT NULL
            `).run(migrationSiteUrl);
            db.exec(`
                DROP TABLE questions;
                ALTER TABLE questions_new RENAME TO questions;
            `);
        }

        if (legacyTables.includes('test_questions')) {
            db.exec(`
                CREATE TABLE test_questions_new (
                    site_url TEXT NOT NULL,
                    test_id TEXT NOT NULL,
                    question_key TEXT NOT NULL,
                    PRIMARY KEY (site_url, test_id, question_key)
                );
            `);
            db.prepare(`
                INSERT OR IGNORE INTO test_questions_new (site_url, test_id, question_key)
                SELECT ?, test_id, question_key
                FROM test_questions
                WHERE test_id IS NOT NULL AND question_key IS NOT NULL
            `).run(migrationSiteUrl);
            db.exec(`
                DROP TABLE test_questions;
                ALTER TABLE test_questions_new RENAME TO test_questions;
            `);
        }

        if (legacyTables.includes('courses')) {
            db.exec(`
                CREATE TABLE courses_new (
                    site_url TEXT NOT NULL,
                    course_id TEXT NOT NULL,
                    name TEXT,
                    updated_at INTEGER,
                    PRIMARY KEY (site_url, course_id)
                );
            `);
            db.prepare(`
                INSERT OR IGNORE INTO courses_new (site_url, course_id, name, updated_at)
                SELECT ?, course_id, name, updated_at
                FROM courses
                WHERE course_id IS NOT NULL
            `).run(migrationSiteUrl);
            db.exec(`
                DROP TABLE courses;
                ALTER TABLE courses_new RENAME TO courses;
            `);
        }

        if (legacyTables.includes('tests_meta')) {
            db.exec(`
                CREATE TABLE tests_meta_new (
                    site_url TEXT NOT NULL,
                    test_id TEXT NOT NULL,
                    course_id TEXT,
                    name TEXT,
                    updated_at INTEGER,
                    PRIMARY KEY (site_url, test_id)
                );
            `);
            db.prepare(`
                INSERT OR IGNORE INTO tests_meta_new (site_url, test_id, course_id, name, updated_at)
                SELECT ?, test_id, course_id, name, updated_at
                FROM tests_meta
                WHERE test_id IS NOT NULL
            `).run(migrationSiteUrl);
            db.exec(`
                DROP TABLE tests_meta;
                ALTER TABLE tests_meta_new RENAME TO tests_meta;
            `);
        }

        if (tableExists('user_progress')) {
            db.exec(`
                CREATE TABLE user_progress_new (
                    site_url TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    test_id TEXT NOT NULL,
                    earned REAL,
                    max REAL,
                    updated_at INTEGER NOT NULL,
                    PRIMARY KEY (site_url, user_id, test_id)
                );
                INSERT INTO user_progress_new (site_url, user_id, test_id, earned, max, updated_at)
                SELECT LOWER(RTRIM(TRIM(site_url), '/')), TRIM(user_id), TRIM(test_id), earned, max, updated_at
                FROM user_progress
                WHERE site_url IS NOT NULL AND TRIM(site_url) != ''
                  AND user_id IS NOT NULL AND TRIM(user_id) != ''
                  AND test_id IS NOT NULL AND TRIM(test_id) != ''
                ORDER BY updated_at ASC
                ON CONFLICT(site_url, user_id, test_id) DO UPDATE SET
                    earned = CASE
                        WHEN excluded.earned IS NOT NULL AND (user_progress_new.earned IS NULL OR excluded.earned > user_progress_new.earned)
                        THEN excluded.earned
                        ELSE user_progress_new.earned
                    END,
                    max = CASE
                        WHEN excluded.earned IS NOT NULL AND (user_progress_new.earned IS NULL OR excluded.earned > user_progress_new.earned)
                        THEN COALESCE(excluded.max, user_progress_new.max)
                        ELSE COALESCE(user_progress_new.max, excluded.max)
                    END,
                    updated_at = MAX(user_progress_new.updated_at, excluded.updated_at);
                DROP TABLE user_progress;
                ALTER TABLE user_progress_new RENAME TO user_progress;
            `);
        }

        db.exec('COMMIT');
        console.log(
            `Міграцію завершено: таблиці [${legacyTables.join(', ')}] прив'язано до "${migrationSiteUrl}".`
        );
    } catch (err) {
        try {
            db.exec('ROLLBACK');
        } catch {}
        console.error(`CRITICAL: Помилка міграції БД (${err.message}). Дані збережено у ${backupPath}`);
        process.exit(1);
    }
}

migrateLegacySchemaIfNeeded();
createSchema();

if (tableExists('questions') && !hasColumn('questions', 'updated_by')) {
    db.exec('ALTER TABLE questions ADD COLUMN updated_by TEXT;');
}

if (tokenState.map.size === 0) {
    console.error(`CRITICAL: Не задано жодного валідного токена!`);
    console.error(`Створіть файл ${TOKENS_FILE} у форматі:`);
    console.error(JSON.stringify({
        'https://moodle.one-uni.edu.ua': {
            '101-ДK': 'ваш_токен_1',
            '101-ПK': 'ваш_токен_2'
        }
    }, null, 2));
    console.error('Або задайте API_TOKEN разом із DEFAULT_SITE_URL у змінних середовища.');
    process.exit(1);
}

const countQuestionsBySiteStmt = db.prepare(`
    SELECT COUNT(*) AS total FROM questions WHERE site_url = ?
`);

const countTestsBySiteStmt = db.prepare(`
    SELECT COUNT(*) AS total FROM (
        SELECT DISTINCT test_id FROM test_questions WHERE site_url = ?
        UNION
        SELECT test_id FROM tests_meta WHERE site_url = ?
    )
`);

const getQuestionsSinceStmt = db.prepare(`
    SELECT * FROM questions WHERE site_url = ? AND updated_at > ?
`);

const getTestsFullStmt = db.prepare(`
    WITH all_test_ids AS (
        SELECT DISTINCT test_id FROM test_questions WHERE site_url = ?
        UNION
        SELECT test_id FROM tests_meta WHERE site_url = ?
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
        LEFT JOIN questions q
            ON q.site_url = tq.site_url AND q.key = tq.question_key
        WHERE tq.site_url = ?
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
    LEFT JOIN tests_meta tm ON tm.site_url = ? AND tm.test_id = a.test_id
    LEFT JOIN courses c ON c.site_url = ? AND c.course_id = tm.course_id
`);

const getCoursesStmt = db.prepare(`
    SELECT course_id, name, updated_at FROM courses WHERE site_url = ?
`);

const getCourseNameByIdStmt = db.prepare(`
    SELECT name FROM courses WHERE site_url = ? AND course_id = ?
`);

const upsertCourseStmt = db.prepare(`
    INSERT INTO courses (site_url, course_id, name, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(site_url, course_id) DO UPDATE SET
        name = COALESCE(NULLIF(excluded.name, ''), courses.name),
        updated_at = excluded.updated_at
    WHERE COALESCE(NULLIF(excluded.name, ''), courses.name) IS NOT courses.name
`);

const upsertTestMetaStmt = db.prepare(`
    INSERT INTO tests_meta (site_url, test_id, course_id, name, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(site_url, test_id) DO UPDATE SET
        course_id = COALESCE(NULLIF(excluded.course_id, ''), tests_meta.course_id),
        name = COALESCE(NULLIF(excluded.name, ''), tests_meta.name),
        updated_at = excluded.updated_at
    WHERE COALESCE(NULLIF(excluded.course_id, ''), tests_meta.course_id) IS NOT tests_meta.course_id
       OR COALESCE(NULLIF(excluded.name, ''), tests_meta.name) IS NOT tests_meta.name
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

const selectQuestionStmt = db.prepare(`
    SELECT * FROM questions WHERE site_url = ? AND key = ?
`);

const upsertQuestionStmt = db.prepare(`
    INSERT INTO questions (
        site_url, key, qid, fingerprint, type, question,
        media, answers, correct_answers, wrong_answers, updated_at, updated_by
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(site_url, key) DO UPDATE SET
        correct_answers = excluded.correct_answers,
        wrong_answers = excluded.wrong_answers,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
`);

const insertTestLinkStmt = db.prepare(`
    INSERT OR IGNORE INTO test_questions (site_url, test_id, question_key)
    VALUES (?, ?, ?)
`);

function saveUserTestProgress(siteUrl, userId, testId, resultObj = null, fallbackTime = Date.now()) {
    const cleanUser = userId ? String(userId).trim() : null;
    const cleanTest = testId ? String(testId).trim() : null;
    if (!siteUrl || !cleanUser || !cleanTest) return;

    const earned = normalizeScoreValue(resultObj?.earned);
    const max = normalizeScoreValue(resultObj?.max);
    const updatedAt = Number(resultObj?.updatedAt) || fallbackTime;

    upsertUserProgressStmt.run(siteUrl, cleanUser, cleanTest, earned, max, updatedAt);
}

function removeUserTestProgress(siteUrl, userId, testId) {
    const cleanUser = userId ? String(userId).trim() : null;
    const cleanTest = testId ? String(testId).trim() : null;
    if (!siteUrl || !cleanUser || !cleanTest) return;

    deleteUserProgressStmt.run(siteUrl, cleanUser, cleanTest);
}

function buildUserProgressMap(siteUrl, userId) {
    const cleanUser = userId ? String(userId).trim() : null;
    if (!siteUrl || !cleanUser) return {};

    const rows = getUserProgressStmt.all(siteUrl, cleanUser);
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

function saveMetadata(siteUrl, { courseId, courseName, tests }, now = Date.now()) {
    const cleanCourseId = courseId ? String(courseId).trim() : null;
    const cleanCourseName = normalizeLabel(courseName);

    if (cleanCourseId) {
        upsertCourseStmt.run(siteUrl, cleanCourseId, cleanCourseName, now);
    }

    if (Array.isArray(tests)) {
        for (const t of tests) {
            const cleanTestId = t?.testId ? String(t.testId).trim() : null;
            if (!cleanTestId) continue;

            const itemCourseId = t?.courseId ? String(t.courseId).trim() : cleanCourseId;
            const knownCourseName = cleanCourseName
                || (itemCourseId ? getCourseNameByIdStmt.get(siteUrl, itemCourseId)?.name : null);

            let cleanTestName = normalizeLabel(t?.testName);
            if (cleanTestName && knownCourseName && cleanTestName === knownCourseName) {
                cleanTestName = null;
            }

            upsertTestMetaStmt.run(siteUrl, cleanTestId, itemCourseId, cleanTestName, now);
        }
    }
}

function buildTestsMap(siteUrl) {
    const rows = getTestsFullStmt.all(siteUrl, siteUrl, siteUrl, siteUrl, siteUrl);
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

function buildCoursesMap(siteUrl) {
    const rows = getCoursesStmt.all(siteUrl);
    const coursesMap = {};
    for (const row of rows) {
        coursesMap[row.course_id] = {
            id: row.course_id,
            name: row.name || `Курс #${row.course_id}`
        };
    }
    return coursesMap;
}

function verifySiteMatch(req, res) {
    const rawClientSite = req.body?.siteUrl;
    if (!rawClientSite) return true;

    const cleanClientSite = normalizeSiteUrl(rawClientSite);
    if (!cleanClientSite || cleanClientSite !== req.auth.siteUrl) {
        console.warn(
            `Відхилено запит: група "${req.auth.group}" (${req.auth.siteUrl}) передала чужий siteUrl "${rawClientSite}"`
        );
        res.status(403).json({ error: 'Token is not valid for this Moodle site' });
        return false;
    }
    return true;
}

app.use(cors());
app.use(express.json({ limit: '5mb' }));

function authMiddleware(req, res, next) {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const entry = refreshTokens().get(token);

    if (!entry) {
        return res.status(403).json({ error: 'Invalid or missing token' });
    }

    req.auth = entry; // { group, siteUrl }
    next();
}

app.get('/api/ping', authMiddleware, (req, res) => {
    const { siteUrl, group } = req.auth;
    const row = countQuestionsBySiteStmt.get(siteUrl);
    const testsRow = countTestsBySiteStmt.get(siteUrl, siteUrl);

    res.json({
        status: 'ok',
        siteUrl,
        group,
        totalQuestions: Number(row.total) || 0,
        totalTests: Number(testsRow.total) || 0
    });
});

app.get('/api/db', authMiddleware, (req, res) => {
    const { siteUrl } = req.auth;
    const since = Number(req.query.since) || 0;
    const rows = getQuestionsSinceStmt.all(siteUrl, since);

    const formatted = rows.map((r) => ({
        key: r.key,
        qid: r.qid,
        fingerprint: r.fingerprint,
        type: r.type,
        question: r.question,
        media: safeJsonParse(r.media, []),
        answers: safeJsonParse(r.answers, []),
        correct_answers: safeJsonParse(r.correct_answers, []),
        wrong_answers: safeJsonParse(r.wrong_answers, []),
        updated_at: r.updated_at
    }));

    res.json({
        serverTime: Date.now(),
        items: formatted,
        tests: buildTestsMap(siteUrl),
        courses: buildCoursesMap(siteUrl)
    });
});

app.post('/api/profile/sync', authMiddleware, (req, res) => {
    if (!verifySiteMatch(req, res)) return;

    const { siteUrl } = req.auth;
    const userId = req.body?.userId ? String(req.body.userId).trim() : null;
    const completedTests = req.body?.completedTests;
    const removedTests = req.body?.removedTests;

    if (!userId) {
        return res.status(400).json({ error: 'Missing userId' });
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
        try { db.exec('ROLLBACK'); } catch {}
        return res.status(500).json({ error: err.message });
    }

    res.json({
        status: 'ok',
        completedTests: buildUserProgressMap(siteUrl, userId)
    });
});

app.post('/api/meta', authMiddleware, (req, res) => {
    if (!verifySiteMatch(req, res)) return;

    const { siteUrl } = req.auth;
    const { courseId, courseName, tests } = req.body || {};

    if (!courseId && (!Array.isArray(tests) || !tests.length)) {
        return res.status(400).json({ error: 'Missing courseId or tests array' });
    }

    db.exec('BEGIN TRANSACTION');
    try {
        saveMetadata(siteUrl, { courseId, courseName, tests }, Date.now());
        db.exec('COMMIT');
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch {}
        return res.status(500).json({ error: err.message });
    }

    res.json({
        status: 'ok',
        tests: buildTestsMap(siteUrl),
        courses: buildCoursesMap(siteUrl)
    });
});

app.post('/api/sync', authMiddleware, (req, res) => {
    if (!verifySiteMatch(req, res)) return;

    const { siteUrl, group } = req.auth;
    const incoming = Array.isArray(req.body?.items) ? req.body.items : [];
    const payloadTestId = req.body?.testId ? String(req.body.testId) : null;
    const payloadTestName = req.body?.testName ? String(req.body.testName) : null;
    const payloadCourseId = req.body?.courseId ? String(req.body.courseId) : null;
    const payloadCourseName = req.body?.courseName ? String(req.body.courseName) : null;
    const payloadUserId = req.body?.userId ? String(req.body.userId).trim() : null;
    const payloadPersonalResult = req.body?.personalResult || null;

    const now = Date.now();

    if (!incoming.length) {
        db.exec('BEGIN TRANSACTION');
        try {
            if (payloadTestId || payloadCourseId) {
                saveMetadata(siteUrl, {
                    courseId: payloadCourseId,
                    courseName: payloadCourseName,
                    tests: payloadTestId ? [{ testId: payloadTestId, testName: payloadTestName }] : []
                }, now);
            }
            if (payloadUserId && payloadTestId) {
                saveUserTestProgress(siteUrl, payloadUserId, payloadTestId, payloadPersonalResult, now);
            }
            db.exec('COMMIT');
        } catch (err) {
            try { db.exec('ROLLBACK'); } catch {}
            return res.status(500).json({ error: err.message });
        }

        const response = {
            status: 'ok',
            merged: 0,
            tests: buildTestsMap(siteUrl),
            courses: buildCoursesMap(siteUrl)
        };
        if (payloadUserId) {
            response.completedTests = buildUserProgressMap(siteUrl, payloadUserId);
        }
        return res.json(response);
    }

    let mergedCount = 0;

    db.exec('BEGIN TRANSACTION');
    try {
        saveMetadata(siteUrl, {
            courseId: payloadCourseId,
            courseName: payloadCourseName,
            tests: payloadTestId ? [{ testId: payloadTestId, testName: payloadTestName }] : []
        }, now);

        if (payloadUserId && payloadTestId) {
            saveUserTestProgress(siteUrl, payloadUserId, payloadTestId, payloadPersonalResult, now);
        }

        for (const item of incoming) {
            const cleanKey = item?.key ? String(item.key).trim() : '';
            if (!cleanKey) continue;

            const existing = selectQuestionStmt.get(siteUrl, cleanKey);
            const prevCorrectArr = existing ? safeJsonParse(existing.correct_answers, []) : [];
            const prevWrongArr = existing ? safeJsonParse(existing.wrong_answers, []) : [];

            const correctSet = new Set(Array.isArray(prevCorrectArr) ? prevCorrectArr : []);
            const wrongSet = new Set(Array.isArray(prevWrongArr) ? prevWrongArr : []);

            (Array.isArray(item.correct_answers) ? item.correct_answers : []).forEach((c) => {
                if (c) {
                    correctSet.add(c);
                    wrongSet.delete(c);
                }
            });

            (Array.isArray(item.wrong_answers) ? item.wrong_answers : []).forEach((w) => {
                if (w && !correctSet.has(w)) {
                    wrongSet.add(w);
                }
            });

            const nextCorrectJson = JSON.stringify(Array.from(correctSet));
            const nextWrongJson = JSON.stringify(Array.from(wrongSet));

            const hasAnswerChange = !existing
                || existing.correct_answers !== nextCorrectJson
                || existing.wrong_answers !== nextWrongJson;

            if (hasAnswerChange) {
                upsertQuestionStmt.run(
                    siteUrl,
                    cleanKey,
                    item.qid || existing?.qid || null,
                    item.fingerprint || existing?.fingerprint || null,
                    item.type || existing?.type || 'unknown',
                    item.question || existing?.question || '',
                    JSON.stringify(item.media || (existing ? safeJsonParse(existing.media, []) : [])),
                    JSON.stringify(item.answers || (existing ? safeJsonParse(existing.answers, []) : [])),
                    nextCorrectJson,
                    nextWrongJson,
                    now,
                    group
                );
            }

            const linkTestId = item.testId ? String(item.testId).trim() : payloadTestId;
            if (linkTestId) {
                insertTestLinkStmt.run(siteUrl, linkTestId, cleanKey);
                if (item.testName || item.courseId) {
                    saveMetadata(siteUrl, {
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
        try { db.exec('ROLLBACK'); } catch {}
        return res.status(500).json({ error: err.message });
    }

    const totalRow = countQuestionsBySiteStmt.get(siteUrl);
    const response = {
        status: 'ok',
        merged: mergedCount,
        total: Number(totalRow.total) || 0,
        tests: buildTestsMap(siteUrl),
        courses: buildCoursesMap(siteUrl)
    };

    if (payloadUserId) {
        response.completedTests = buildUserProgressMap(siteUrl, payloadUserId);
    }

    res.json(response);
});

app.listen(PORT, () => {
    console.log(
        `Moodle Sync API listening on port ${PORT} (${tokenState.map.size} токен(ів), ${tokenState.sitesCount} сайт(ів), tokens: ${TOKENS_FILE})`
    );
});