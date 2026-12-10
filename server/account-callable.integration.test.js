'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

function fakeToken(payload) {
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'none' })}.${encode(payload)}.signature`;
}

test('emulator callable requires App Check and Google auth before creating an account',
    { skip: !process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_DEBUG_MODE !== 'true' }, async () => {
        assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(localhost|127\.0\.0\.1):\d+$/);
        const baseUrl = 'http://127.0.0.1:5001/demo-sanguo/asia-southeast1/';
        const appCheck = fakeToken({ sub: 'test-app' });
        const auth = fakeToken({ sub: `test-${randomUUID()}`, firebase: { sign_in_provider: 'google.com' } });
        const data = { legacy: { progress: JSON.stringify({ version: 1, gold: 950 }) } };
        async function call(name, payload, headers) {
            return fetch(baseUrl + name, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...headers },
                body: JSON.stringify({ data: payload })
            });
        }

        const name = 'initializeAccountTest';
        assert.equal((await call(name, data, { Authorization: `Bearer ${auth}` })).status, 401);
        assert.equal((await call(name, data, { 'X-Firebase-AppCheck': appCheck })).status, 401);
        const headers = {
            Authorization: `Bearer ${auth}`,
            'X-Firebase-AppCheck': appCheck
        };
        const response = await call(name, data, headers);
        assert.equal(response.status, 200);
        assert.deepEqual((await response.json()).result,
            { balance: 950, debt: 0, created: true, conflict: false, requiresRestore: false });
        const activeResponse = await call('getActiveSaveTest', {}, headers);
        assert.equal(activeResponse.status, 200);
        assert.equal((await activeResponse.json()).result.balance, 950);
        const editableResponse = await call('getSaveForUpdateTest', {}, headers);
        assert.equal(editableResponse.status, 200);
        assert.equal((await editableResponse.json()).result.revision, 0);
        const save = {
            snapshot: { progress: data.legacy.progress, career: '{"chapterStars":[2]}', dailyRecruitAd: null },
            expectedRevision: 0,
            requestId: randomUUID()
        };
        assert.equal((await call('saveProgressTest', save, { Authorization: `Bearer ${auth}` })).status, 401);
        const savedResponse = await call('saveProgressTest', save, headers);
        assert.equal(savedResponse.status, 200);
        assert.equal((await savedResponse.json()).result.revision, 1);
        assert.equal((await call('saveProgressTest', { ...save, requestId: randomUUID() }, headers)).status, 400);

        const incoming = { legacy: { progress: JSON.stringify({ version: 1, gold: 2000 }) } };
        const conflictResponse = await call(name, incoming, headers);
        assert.equal(conflictResponse.status, 200);
        const conflict = (await conflictResponse.json()).result;
        assert.equal(conflict.conflict, true);
        assert.notEqual((await call('getActiveSaveTest', {}, headers)).status, 200);
        const otherHeaders = {
            Authorization: `Bearer ${fakeToken({ sub: `other-${randomUUID()}`, firebase: { sign_in_provider: 'google.com' } })}`,
            'X-Firebase-AppCheck': appCheck
        };
        assert.notEqual((await call('getSaveConflictTest', { conflictId: conflict.conflictId }, otherHeaders)).status, 200);
        const previewResponse = await call('getSaveConflictTest', { conflictId: conflict.conflictId }, headers);
        assert.equal(previewResponse.status, 200);
        const preview = (await previewResponse.json()).result;
        assert.equal(JSON.parse(preview.original.progress).gold, 950);
        assert.equal(JSON.parse(preview.incoming.progress).gold, 2000);
        const selection = { conflictId: conflict.conflictId, choice: 'incoming' };
        const result = await call('resolveSaveConflictTest', selection, headers);
        assert.equal(result.status, 200);
        assert.deepEqual((await result.json()).result,
            { balance: 950, debt: 0, snapshot: { progress: incoming.legacy.progress, career: null, dailyRecruitAd: null } });
        assert.equal((await call('resolveSaveConflictTest', selection, headers)).status, 200);
        const resolved = await call('getActiveSaveTest', {}, headers);
        assert.equal(resolved.status, 200);
        assert.equal(JSON.parse((await resolved.json()).result.snapshot.progress).gold, 2000);
    });
