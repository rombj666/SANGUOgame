'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const accountAuth = require('../www/account-auth');
const billingCatalog = require('../www/billing-catalog');
const migration = require('../www/save-migration');

const html = readFileSync(join(__dirname, '..', 'www', 'index.html'), 'utf8');
const id = 'a4d2ec7b-1caa-4ac7-a530-51546d223115';
const progressKey = 'sg_td_v210_progress';
const careerKey = 'sg_td_v210_career';

async function start(initial, failKey, capacitor) {
    const errors = [];
    const console = new VirtualConsole();
    console.on('jsdomError', error => errors.push(error));
    const dom = new JSDOM(html, {
        url: 'https://game.test',
        runScripts: 'dangerously',
        virtualConsole: console,
        beforeParse(window) {
            window.GameAccountAuth = accountAuth;
            window.GameBillingCatalog = billingCatalog;
            window.GameSaveMigration = migration;
            if (capacitor) window.Capacitor = capacitor;
            window.requestAnimationFrame = () => 1;
            window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, {
                get(target, key) {
                    if (key === 'createLinearGradient' || key === 'createRadialGradient') {
                        return () => ({ addColorStop() {} });
                    }
                    return target[key] || (() => {});
                }
            });
            window.HTMLMediaElement.prototype.play = () => Promise.resolve();
            window.HTMLMediaElement.prototype.pause = () => {};
            for (const [key, value] of Object.entries(initial || {})) window.localStorage.setItem(key, value);
            if (failKey) {
                const setItem = window.Storage.prototype.setItem;
                let failed = false;
                window.Storage.prototype.setItem = function (key, value) {
                    if (key === failKey && !failed) { failed = true; throw new Error('storage unavailable'); }
                    return setItem.call(this, key, value);
                };
            }
        }
    });
    await new Promise(resolve => dom.window.addEventListener('load', resolve, { once: true }));
    assert.deepEqual(errors, []);
    return dom;
}

function entries(storage) {
    return Object.fromEntries(Array.from({ length: storage.length }, (_, i) => storage.key(i))
        .map(key => [key, storage.getItem(key)]));
}

test('game starts normally and restores a validated migration before loading progress', async () => {
    const first = await start();
    try {
        assert.ok(first.window.GameApp);
        const storage = first.window.localStorage;
        const original = migration.capture(storage);
        const progress = JSON.parse(original.progress);
        progress.silver = 1234;
        migration.stage(storage, {
            id,
            snapshot: { ...original, progress: JSON.stringify(progress) },
            balance: 950
        });
        const second = await start(entries(storage));
        try {
            assert.ok(second.window.GameApp);
            const restored = JSON.parse(second.window.localStorage.getItem(progressKey));
            assert.equal(restored.gold, 950);
            assert.equal(restored.silver, 1234);
            assert.deepEqual(JSON.parse(second.window.localStorage.getItem('sg_td_v210_migration_backup_' + id)), original);
        } finally {
            second.window.close();
        }
    } finally {
        first.window.close();
    }
});

test('interrupted migration blocks startup and the next launch restores the original save', async () => {
    const first = await start();
    try {
        const storage = first.window.localStorage;
        const savedProgress = JSON.parse(storage.getItem(progressKey));
        storage.setItem(careerKey, JSON.stringify({
            endlessCycle: savedProgress.endlessCycle,
            chapterStars: savedProgress.chapterStars
        }));
        const original = migration.capture(storage);
        migration.stage(storage, {
            id,
            snapshot: { ...original, career: '{"endlessCycle":3,"chapterStars":[]}' },
            balance: 950
        });

        const interrupted = await start(entries(storage), careerKey);
        try {
            assert.match(interrupted.window.document.getElementById('app-container').textContent, /存档恢复失败/);
            assert.equal(interrupted.window.GameApp, undefined);
            const recovered = await start(entries(interrupted.window.localStorage));
            try {
                assert.ok(recovered.window.GameApp);
                assert.equal(JSON.parse(recovered.window.localStorage.getItem(progressKey)).gold, savedProgress.gold);
                assert.equal(recovered.window.localStorage.getItem(careerKey), original.career);
            } finally {
                recovered.window.close();
            }
        } finally {
            interrupted.window.close();
        }
    } finally {
        first.window.close();
    }
});

test('invalid migrated progress blocks the game without changing the existing save', async () => {
    const first = await start();
    try {
        const storage = first.window.localStorage;
        const original = migration.capture(storage);
        const invalid = JSON.parse(original.progress);
        invalid.roster = {};
        migration.stage(storage, {
            id,
            snapshot: { ...original, progress: JSON.stringify(invalid) },
            balance: 950
        });
        const blocked = await start(entries(storage));
        try {
            assert.match(blocked.window.document.getElementById('app-container').textContent, /存档恢复失败/);
            assert.deepEqual(migration.capture(blocked.window.localStorage), original);
            assert.notEqual(blocked.window.localStorage.getItem('sg_td_v210_migration_pending'), null);
        } finally {
            blocked.window.close();
        }
    } finally {
        first.window.close();
    }
});

test('settings show Play prices in debug mode without offering a purchase', async () => {
    const cap = {
        DEBUG: true,
        getPlatform: () => 'android',
        Plugins: {
            GameBillingCatalog: {
                async queryProducts() {
                    return { products: [
                        { productId: 'gold_300', available: true, price: 'RM4.90' },
                        { productId: 'gold_2000', available: true, price: 'RM19.90' },
                        { productId: 'gold_5000', available: false }
                    ] };
                }
            }
        }
    };
    const dom = await start(null, null, cap);
    try {
        dom.window.GameApp.openSettingsModal();
        const panel = dom.window.document.getElementById('billing-test-panel');
        assert.equal(panel.classList.contains('hidden'), false);
        dom.window.GameApp.testBillingCatalog();
        await new Promise(resolve => setImmediate(resolve));
        assert.match(panel.textContent, /300 金元宝：RM4\.90/);
        assert.match(panel.textContent, /5000 金元宝：商品暂不可用/);
        assert.match(panel.textContent, /充值功能尚未开放/);
        assert.equal(panel.querySelectorAll('button').length, 1);
    } finally {
        dom.window.close();
    }
});

test('settings open and close the bundled privacy policy', async () => {
    const dom = await start();
    try {
        const document = dom.window.document;
        document.getElementById('btn-settings').click();
        assert.equal(document.getElementById('modal-settings').classList.contains('hidden'), false);
        const button = Array.from(document.querySelectorAll('#modal-settings button'))
            .find(element => element.textContent.trim() === '隐私政策');
        assert.ok(button);
        button.click();
        const modal = document.getElementById('modal-privacy-policy');
        assert.equal(modal.classList.contains('hidden'), false);
        assert.equal(modal.querySelector('iframe').getAttribute('src'), 'privacy-policy.html');
        assert.match(readFileSync(join(__dirname, '..', 'www', 'privacy-policy.html'), 'utf8'), /隐私政策/);
        modal.querySelector('[aria-label="关闭隐私政策"]').click();
        assert.equal(modal.classList.contains('hidden'), true);
        document.querySelector('#modal-settings button[onclick*="closeModal"]').click();
        document.getElementById('lobby-daily-button').click();
        assert.equal(document.getElementById('modal-daily-tasks').classList.contains('hidden'), true);
    } finally {
        dom.window.close();
    }
});

test('Android release uses a test ad and grants the reward after completion', async () => {
    let prepared;
    let dismissed;
    const plugin = {
        async requestConsentInfo() { return { canRequestAds: true }; },
        async initialize() {},
        async prepareRewardVideoAd(options) { prepared = options; },
        async addListener(name, callback) {
            assert.equal(name, 'onRewardedVideoAdDismissed');
            dismissed = callback;
            return { async remove() {} };
        },
        async showRewardVideoAd() {
            dismissed();
            return { amount: 1 };
        }
    };
    const dom = await start(null, null, {
        DEBUG: false, getPlatform: () => 'android', Plugins: { AdMob: plugin }
    });
    try {
        const storage = dom.window.localStorage;
        const before = JSON.parse(storage.getItem(progressKey)).gold;
        dom.window.GameApp.openGoldAdModal();
        await dom.window.GameApp.triggerAdReward('gold');
        assert.equal(prepared.adId, 'ca-app-pub-3940256099942544/5224354917');
        assert.equal(JSON.parse(storage.getItem(progressKey)).gold, before + 100);
    } finally {
        dom.window.close();
    }
});

test('test ads remain unavailable outside Android, without the plugin, or when consent is denied', async () => {
    let prepared = false;
    const plugin = {
        async requestConsentInfo() { return { canRequestAds: false }; },
        async prepareRewardVideoAd() { prepared = true; }
    };
    for (const cap of [
        { DEBUG: false, getPlatform: () => 'web', Plugins: { AdMob: plugin } },
        { DEBUG: false, getPlatform: () => 'android', Plugins: {} },
        { DEBUG: false, getPlatform: () => 'android', Plugins: { AdMob: plugin } }
    ]) {
        const dom = await start(null, null, cap);
        try {
            const storage = dom.window.localStorage;
            const before = JSON.parse(storage.getItem(progressKey)).gold;
            dom.window.GameApp.openGoldAdModal();
            await dom.window.GameApp.triggerAdReward('gold');
            assert.equal(prepared, false);
            assert.equal(JSON.parse(storage.getItem(progressKey)).gold, before);
        } finally {
            dom.window.close();
        }
    }
});

test('a cancelled release test ad does not grant a reward', async () => {
    const plugin = {
        async requestConsentInfo() { return { canRequestAds: true }; },
        async initialize() {},
        async prepareRewardVideoAd() {},
        async addListener() { return { async remove() {} }; },
        async showRewardVideoAd() {
            throw Object.assign(new Error('cancelled'), { code: 'REWARDED_AD_CANCELLED' });
        }
    };
    const dom = await start(null, null, {
        DEBUG: false, getPlatform: () => 'android', Plugins: { AdMob: plugin }
    });
    try {
        const storage = dom.window.localStorage;
        const before = JSON.parse(storage.getItem(progressKey)).gold;
        dom.window.GameApp.openGoldAdModal();
        await dom.window.GameApp.triggerAdReward('gold');
        assert.equal(JSON.parse(storage.getItem(progressKey)).gold, before);
    } finally {
        dom.window.close();
    }
});
