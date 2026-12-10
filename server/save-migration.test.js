'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { capture, stage, recover } = require('../www/save-migration');

const id = 'a4d2ec7b-1caa-4ac7-a530-51546d223115';
const progressKey = 'sg_td_v210_progress';
const careerKey = 'sg_td_v210_career';
const adKey = 'sg_td_v210_daily_free_summon';

function fixture() {
    const data = new Map([
        [progressKey, '{"version":1,"gold":600}'],
        [careerKey, '{"endlessCycle":2}']
    ]);
    let failKey = null;
    let failOperation = null;
    return {
        data,
        failOnce(key, operation) { failKey = key; failOperation = operation || null; },
        getItem(key) { return data.has(key) ? data.get(key) : null; },
        setItem(key, value) {
            if (key === failKey && (!failOperation || failOperation === 'set')) {
                failKey = null;
                throw new Error('storage unavailable');
            }
            data.set(key, value);
        },
        removeItem(key) {
            if (key === failKey && (!failOperation || failOperation === 'remove')) {
                failKey = null;
                throw new Error('storage unavailable');
            }
            data.delete(key);
        }
    };
}

const desired = { progress: '{"version":1,"gold":9999}', career: '{"endlessCycle":3}', dailyRecruitAd: null };
const validate = progress => { if (progress.version !== 1) throw new Error('Invalid save'); };

test('stages without changing live save and restores using the server balance', () => {
    const storage = fixture();
    const original = capture(storage);
    stage(storage, { id, snapshot: desired, balance: 950 });
    assert.deepEqual(capture(storage), original);
    assert.equal(recover(storage, validate), 'restored');
    assert.deepEqual(capture(storage), {
        progress: '{"version":1,"gold":950}', career: '{"endlessCycle":3}', dailyRecruitAd: null
    });
    assert.deepEqual(JSON.parse(storage.getItem('sg_td_v210_migration_backup_' + id)), original);
    assert.equal(recover(storage, validate), 'none');
    assert.throws(() => stage(storage, { id, snapshot: desired, balance: 950 }), /already attempted/);
});

test('an interrupted restore is rolled back without discarding the backup', () => {
    const storage = fixture();
    const original = capture(storage);
    stage(storage, { id, snapshot: desired, balance: 950 });
    storage.failOnce(careerKey);
    assert.throws(() => recover(storage, validate), /storage unavailable/);
    assert.equal(recover(storage, validate), 'rolledBack');
    assert.deepEqual(capture(storage), original);
    assert.deepEqual(JSON.parse(storage.getItem('sg_td_v210_migration_backup_' + id)), original);
    assert.equal(recover(storage, validate), 'none');
});

test('invalid input or backup write failure never changes the original save', () => {
    const storage = fixture();
    const original = capture(storage);
    stage(storage, { id, snapshot: desired, balance: 950 });
    assert.throws(() => stage(storage, { id, snapshot: desired, balance: 950 }), /already pending/);
    assert.throws(() => recover(storage, () => { throw new Error('invalid progress'); }), /invalid progress/);
    assert.deepEqual(capture(storage), original);
    storage.failOnce('sg_td_v210_migration_backup_' + id);
    assert.throws(() => recover(storage, validate), /storage unavailable/);
    assert.deepEqual(capture(storage), original);
});

test('invalid recovery journal is not discarded or applied', () => {
    const storage = fixture();
    const original = capture(storage);
    storage.setItem('sg_td_v210_migration_journal', '{"backupKey":"wrong"}');
    assert.throws(() => recover(storage, validate), /Invalid save recovery journal/);
    assert.deepEqual(capture(storage), original);
    assert.notEqual(storage.getItem('sg_td_v210_migration_journal'), null);
});

test('a crash after applying the save but before clearing the journal still rolls back', () => {
    const storage = fixture();
    const original = capture(storage);
    stage(storage, { id, snapshot: desired, balance: 950 });
    storage.failOnce('sg_td_v210_migration_journal', 'remove');
    assert.throws(() => recover(storage, validate), /storage unavailable/);
    assert.notDeepEqual(capture(storage), original);
    assert.equal(recover(storage, validate), 'rolledBack');
    assert.deepEqual(capture(storage), original);
});

test('invalid auxiliary saves do not overwrite local data', () => {
    const storage = fixture();
    const original = capture(storage);
    stage(storage, { id, snapshot: { ...desired, dailyRecruitAd: '{"date":"bad","count":1}' }, balance: 950 });
    assert.throws(() => recover(storage, validate), /Invalid ad usage save/);
    assert.deepEqual(capture(storage), original);
});
