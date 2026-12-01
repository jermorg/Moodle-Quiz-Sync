export const clean = (str) => (str || '')
    .replace(/\u00A0/g, ' ')
    .replace(/[’`ʼ]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

export const makeHash = (str) => {
    let hash = 5381;
    for (let i = 0; i < str.length; i++) {
        hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
    }
    return (hash >>> 0).toString(16);
};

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
    const flagData = $block.find('.questionflagpostdata').val() || '';
    const flagMatch = flagData.match(/qid=(\d+)/);
    if (flagMatch) return flagMatch[1];

    let foundId = null;
    $block.find('.qtext img, .answer img').each((_, img) => {
        const urlMatch = ($(img).attr('src') || '').match(/\/questiontext\/\d+\/\d+\/(\d+)\//);
        if (urlMatch) {
            foundId = urlMatch[1];
            return false;
        }
    });
    return foundId;
};

export const extractMediaSignatures = ($container) => {
    if (!$container.length) return [];
    return $container.find('img, audio, video, source').map((_, el) => {
        const src = ($(el).attr('src') || '').split('?')[0];
        if (!src) return '';

        const moodleMatch = src.match(/\/question\/(?:answer|questiontext)\/\d+\/\d+\/(\d+)\/([^/]+)$/);
        if (moodleMatch) {
            return `${moodleMatch[1]}/${moodleMatch[2]}`;
        }

        return src.split('/').pop() || '';
    }).get().filter(Boolean);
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
