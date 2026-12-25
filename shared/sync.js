import { addQuestionsToDatabase, replaceDatabase, clearDatabase } from '../database/db.js';
import { extractTestId } from './utils.js';

export const SYNC_CONFIG_KEY = 'syncConfig';
export const TESTS_STORAGE_KEY = 'testsStats';
export const COURSES_STORAGE_KEY = 'coursesMap';
export const PERSONAL_TESTS_KEY = 'personalCompletedTests';
export const ACTIVE_PROFILE_KEY = 'activeMoodleProfile';

export function buildProfileKey(siteUrl, userId) {
    if (!siteUrl || !userId) return null;
    return `${siteUrl}:${userId}`;
}

async function apiRequest(path, { serverUrl, token, method = 'GET', body = null, errorPrefix = 'Помилка запиту' }) {
    const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
    const headers = {
        'Authorization': `Bearer ${token.trim()}`,
        'ngrok-skip-browser-warning': '1'
    };
    const options = { method, headers };

    if (body !== null) {
        headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(body);
    }

    const res = await fetch(`${cleanUrl}${path}`, options);
    if (!res.ok) {
        if (res.status === 403 && path === '/api/ping') {
            throw new Error('Невірний секретний токен (403)');
        }
        throw new Error(`${errorPrefix}: ${res.status}`);
    }

    return res.json();
}

async function saveMetaToStorage(data) {
    const storageUpdate = {};
    if (data?.tests && typeof data.tests === 'object') {
        storageUpdate[TESTS_STORAGE_KEY] = data.tests;
    }
    if (data?.courses && typeof data.courses === 'object') {
        storageUpdate[COURSES_STORAGE_KEY] = data.courses;
    }
    if (Object.keys(storageUpdate).length) {
        await chrome.storage.local.set(storageUpdate);
    }
}

export async function setActiveMoodleProfile(identity) {
    if (!identity?.siteUrl || !identity?.userId) return null;
    const profile = {
        siteUrl: identity.siteUrl,
        userId: String(identity.userId),
        userName: identity.userName || null,
        updatedAt: Date.now()
    };
    await chrome.storage.local.set({ [ACTIVE_PROFILE_KEY]: profile });
    return profile;
}

export async function getCachedPersonalTests(siteUrl, userId) {
    const profileKey = buildProfileKey(siteUrl, userId);
    if (!profileKey) return {};

    const data = await chrome.storage.local.get([PERSONAL_TESTS_KEY]);
    const allProfiles = data[PERSONAL_TESTS_KEY];
    if (!allProfiles || typeof allProfiles !== 'object') return {};

    return allProfiles[profileKey] || {};
}

async function setCachedPersonalTests(siteUrl, userId, completedTests) {
    const profileKey = buildProfileKey(siteUrl, userId);
    if (!profileKey) return;

    const cleanMap = (completedTests && typeof completedTests === 'object') ? completedTests : {};
    const data = await chrome.storage.local.get([PERSONAL_TESTS_KEY]);
    const allProfiles = data[PERSONAL_TESTS_KEY] || {};

    await chrome.storage.local.set({
        [PERSONAL_TESTS_KEY]: {
            ...allProfiles,
            [profileKey]: cleanMap
        }
    });
}

export async function getSyncConfig() {
    const data = await chrome.storage.local.get([SYNC_CONFIG_KEY]);
    return data[SYNC_CONFIG_KEY] || null;
}

export async function saveSyncConfig(serverUrl, token) {
    const config = {
        serverUrl: serverUrl.trim().replace(/\/+$/, ''),
        token: token.trim(),
        lastSync: 0
    };
    await chrome.storage.local.set({ [SYNC_CONFIG_KEY]: config });
    return config;
}

export async function clearSyncConfig() {
    await clearDatabase();
    await chrome.storage.local.remove([
        SYNC_CONFIG_KEY,
        TESTS_STORAGE_KEY,
        COURSES_STORAGE_KEY,
        PERSONAL_TESTS_KEY
    ]);
}

export async function clearDataCache() {
    await clearDatabase();
    await chrome.storage.local.remove([
        TESTS_STORAGE_KEY,
        COURSES_STORAGE_KEY,
        PERSONAL_TESTS_KEY
    ]);

    const config = await getSyncConfig();
    if (config) {
        await chrome.storage.local.set({
            [SYNC_CONFIG_KEY]: { ...config, lastSync: 0 }
        });
    }

    try {
        for (const key of Object.keys(sessionStorage)) {
            if (key.startsWith('mh_')) {
                sessionStorage.removeItem(key);
            }
        }
    } catch {}
}

export function testServerConnection(serverUrl, token) {
    return apiRequest('/api/ping', {
        serverUrl,
        token,
        errorPrefix: 'Сервер повернув помилку'
    });
}

export async function pullFromServer(forceFull = false) {
    const config = await getSyncConfig();
    if (!config?.serverUrl || !config?.token) return null;

    const since = forceFull ? 0 : (config.lastSync || 0);
    const { serverTime, items, tests, courses } = await apiRequest(`/api/db?since=${since}`, {
        serverUrl: config.serverUrl,
        token: config.token,
        errorPrefix: 'Помилка завантаження'
    });

    const latestConfig = await getSyncConfig();
    if (
        !latestConfig ||
        latestConfig.serverUrl !== config.serverUrl ||
        latestConfig.token !== config.token
    ) {
        return null;
    }

    const safeItems = Array.isArray(items) ? items : [];
    if (forceFull) {
        await replaceDatabase(safeItems);
    } else if (safeItems.length > 0) {
        await addQuestionsToDatabase(safeItems);
    }

    await chrome.storage.local.set({
        [SYNC_CONFIG_KEY]: { ...latestConfig, lastSync: serverTime },
        [TESTS_STORAGE_KEY]: (tests && typeof tests === 'object') ? tests : {},
        [COURSES_STORAGE_KEY]: (courses && typeof courses === 'object') ? courses : {}
    });

    return safeItems.length;
}

export async function pullProfileFromServer(siteUrl, userId, { force = false } = {}) {
    const config = await getSyncConfig();
    const profileKey = buildProfileKey(siteUrl, userId);
    if (!config?.serverUrl || !config?.token || !profileKey) return null;

    const throttleKey = `mh_profile_sync_${profileKey}`;
    const lastRun = Number(sessionStorage.getItem(throttleKey) || 0);
    if (!force && Date.now() - lastRun < 30_000) {
        return getCachedPersonalTests(siteUrl, userId);
    }

    const { completedTests } = await apiRequest('/api/profile/sync', {
        serverUrl: config.serverUrl,
        token: config.token,
        method: 'POST',
        body: { siteUrl, userId: String(userId) },
        errorPrefix: 'Помилка завантаження профілю'
    });

    await setCachedPersonalTests(siteUrl, userId, completedTests);
    sessionStorage.setItem(throttleKey, String(Date.now()));

    return completedTests || {};
}

export async function forceSyncAll(profile = null) {
    await clearDataCache();

    const added = await pullFromServer(true);

    let targetSiteUrl = profile?.siteUrl || null;
    let targetUserId = profile?.userId || null;

    if (!targetUserId) {
        const storage = await chrome.storage.local.get([ACTIVE_PROFILE_KEY]);
        const savedProfile = storage[ACTIVE_PROFILE_KEY];
        if (savedProfile?.siteUrl && savedProfile?.userId) {
            targetSiteUrl = savedProfile.siteUrl;
            targetUserId = savedProfile.userId;
        }
    }

    if (targetSiteUrl && targetUserId) {
        await pullProfileFromServer(targetSiteUrl, targetUserId, { force: true });
    }

    return added;
}

export async function pushSingleTestResultToServer(siteUrl, userId, testId, scoreObj = null) {
    const config = await getSyncConfig();
    const profileKey = buildProfileKey(siteUrl, userId);
    if (!config?.serverUrl || !config?.token || !profileKey || !testId) return null;

    const cached = await getCachedPersonalTests(siteUrl, userId);
    const prev = cached[testId];

    if (prev) {
        const hasNewScore = scoreObj && scoreObj.earned !== null;
        const isBetter = hasNewScore && (prev.earned === null || scoreObj.earned > prev.earned);
        if (!isBetter) return cached;
    }

    const { completedTests } = await apiRequest('/api/profile/sync', {
        serverUrl: config.serverUrl,
        token: config.token,
        method: 'POST',
        body: {
            siteUrl,
            userId: String(userId),
            completedTests: {
                [String(testId)]: {
                    earned: scoreObj ? scoreObj.earned : null,
                    max: scoreObj ? scoreObj.max : null,
                    updatedAt: Date.now()
                }
            }
        },
        errorPrefix: 'Помилка збереження результату тесту'
    });

    await setCachedPersonalTests(siteUrl, userId, completedTests);
    sessionStorage.setItem(`mh_profile_sync_${profileKey}`, String(Date.now()));

    return completedTests || {};
}

export async function toggleManualTestStatus(siteUrl, userId, testId) {
    const config = await getSyncConfig();
    const profileKey = buildProfileKey(siteUrl, userId);
    if (!config?.serverUrl || !config?.token || !profileKey || !testId) {
        return false;
    }

    const id = String(testId);
    const cached = await getCachedPersonalTests(siteUrl, userId);
    const willBeCompleted = !cached[id];

    const optimisticMap = { ...cached };
    if (willBeCompleted) {
        optimisticMap[id] = { earned: null, max: null, manual: true, updatedAt: Date.now() };
    } else {
        delete optimisticMap[id];
    }
    await setCachedPersonalTests(siteUrl, userId, optimisticMap);

    try {
        const { completedTests } = await apiRequest('/api/profile/sync', {
            serverUrl: config.serverUrl,
            token: config.token,
            method: 'POST',
            body: {
                siteUrl,
                userId: String(userId),
                completedTests: willBeCompleted
                    ? { [id]: { earned: null, max: null, manual: true, updatedAt: Date.now() } }
                    : {},
                removedTests: willBeCompleted ? [] : [id]
            },
            errorPrefix: 'Помилка синхронізації статусу'
        });

        await setCachedPersonalTests(siteUrl, userId, completedTests);
        sessionStorage.setItem(`mh_profile_sync_${profileKey}`, String(Date.now()));

        return willBeCompleted;
    } catch (err) {
        await setCachedPersonalTests(siteUrl, userId, cached);
        throw err;
    }
}

export async function pushMetaToServer({ courseId, courseName, tests }) {
    const config = await getSyncConfig();
    if (!config?.serverUrl || !config?.token) return null;
    if (!courseId && (!Array.isArray(tests) || !tests.length)) return null;

    const data = await apiRequest('/api/meta', {
        serverUrl: config.serverUrl,
        token: config.token,
        method: 'POST',
        body: { courseId, courseName, tests },
        errorPrefix: 'Помилка синхронізації метаданих'
    });

    await saveMetaToStorage(data);
    return data;
}

export async function pushToServer(items, meta = {}) {
    const config = await getSyncConfig();
    if (!config?.serverUrl || !config?.token || !Array.isArray(items) || !items.length) {
        return null;
    }

    const data = await apiRequest('/api/sync', {
        serverUrl: config.serverUrl,
        token: config.token,
        method: 'POST',
        body: {
            testId: meta.testId || extractTestId(),
            testName: meta.testName || null,
            courseId: meta.courseId || null,
            courseName: meta.courseName || null,
            siteUrl: meta.siteUrl || null,
            userId: meta.userId ? String(meta.userId) : null,
            personalResult: meta.personalResult || null,
            items
        },
        errorPrefix: 'Помилка відправки'
    });

    await saveMetaToStorage(data);

    if (data.completedTests && meta.siteUrl && meta.userId) {
        await setCachedPersonalTests(meta.siteUrl, meta.userId, data.completedTests);
    }

    return data;
}
