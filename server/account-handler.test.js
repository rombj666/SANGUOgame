'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAccountHandler, createConflictHandlers } = require('./account-handler');

test('only an authenticated Google user can initialize their own account', async () => {
    const calls = [];
    const handler = createAccountHandler({
        async initialize(input) { calls.push(input); return { balance: 600 }; }
    });

    const auth = { uid: 'player', token: { firebase: { sign_in_provider: 'google.com' } } };
    const legacy = { progress: '{"version":1,"gold":600}' };
    assert.deepEqual(await handler({ auth, data: { legacy } }), { balance: 600 });
    assert.deepEqual(calls, [{ uid: 'player', legacy }]);
    await assert.rejects(handler({ data: { legacy } }), { code: 'unauthenticated' });
    await assert.rejects(handler({
        auth: { uid: 'player', token: { firebase: { sign_in_provider: 'anonymous' } } },
        data: { legacy }
    }), { code: 'unauthenticated' });
    await assert.rejects(handler({ auth, data: { legacy, uid: 'other' } }), { code: 'invalid-argument' });
    await assert.rejects(handler({ auth, data: {} }), { code: 'invalid-argument' });
    assert.equal(calls.length, 1);
});

test('conflict operations use only the authenticated account and reject unexpected fields', async () => {
    const calls = [];
    const handlers = createConflictHandlers({
        async getActiveSave(input) { calls.push(input); },
        async getSaveForUpdate(input) { calls.push(input); },
        async saveProgress(input) { calls.push(input); },
        async getConflict(input) { calls.push(input); },
        async resolveConflict(input) { calls.push(input); }
    });
    const auth = { uid: 'player', token: { firebase: { sign_in_provider: 'google.com' } } };
    await handlers.getActive({ auth, data: {} });
    await handlers.getForUpdate({ auth, data: {} });
    await handlers.save({ auth, data: { snapshot: null, expectedRevision: 0, requestId: 'id' } });
    await handlers.get({ auth, data: { conflictId: 'id' } });
    await handlers.resolve({ auth, data: { conflictId: 'id', choice: 'incoming' } });
    assert.deepEqual(calls, [
        { uid: 'player' },
        { uid: 'player' },
        { uid: 'player', snapshot: null, expectedRevision: 0, requestId: 'id' },
        { uid: 'player', conflictId: 'id' },
        { uid: 'player', conflictId: 'id', choice: 'incoming' }
    ]);
    await assert.rejects(handlers.get({ data: { conflictId: 'id' } }), { code: 'unauthenticated' });
    await assert.rejects(handlers.resolve({
        auth, data: { conflictId: 'id', choice: 'incoming', uid: 'other' }
    }), { code: 'invalid-argument' });
    await assert.rejects(handlers.save({
        auth, data: { snapshot: null, expectedRevision: 0, requestId: 'id', uid: 'other' }
    }), { code: 'invalid-argument' });
    assert.equal(calls.length, 5);
});
