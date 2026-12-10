'use strict';

const { PurchaseError } = require('./purchase');

function googleUid(request) {
    if (!request.auth || !request.auth.uid ||
        request.auth.token?.firebase?.sign_in_provider !== 'google.com') {
        throw new PurchaseError('unauthenticated', 'Google sign-in is required.');
    }
    return request.auth.uid;
}

function validateData(data, keys) {
    if (!data || typeof data !== 'object' || Array.isArray(data) ||
        Object.keys(data).length !== keys.length || keys.some(key => !Object.hasOwn(data, key))) {
        throw new PurchaseError('invalid-argument', 'Invalid account request.');
    }
}

function createAccountHandler(store) {
    return async function initializeAccount(request) {
        const uid = googleUid(request);
        validateData(request.data, ['legacy']);
        return store.initialize({ uid, legacy: request.data.legacy });
    };
}

function createConflictHandlers(store) {
    return {
        async getActive(request) {
            const uid = googleUid(request);
            validateData(request.data, []);
            return store.getActiveSave({ uid });
        },
        async getForUpdate(request) {
            const uid = googleUid(request);
            validateData(request.data, []);
            return store.getSaveForUpdate({ uid });
        },
        async save(request) {
            const uid = googleUid(request);
            validateData(request.data, ['snapshot', 'expectedRevision', 'requestId']);
            return store.saveProgress({ uid, ...request.data });
        },
        async get(request) {
            const uid = googleUid(request);
            validateData(request.data, ['conflictId']);
            return store.getConflict({ uid, conflictId: request.data.conflictId });
        },
        async resolve(request) {
            const uid = googleUid(request);
            validateData(request.data, ['conflictId', 'choice']);
            return store.resolveConflict({ uid, conflictId: request.data.conflictId, choice: request.data.choice });
        }
    };
}

module.exports = { createAccountHandler, createConflictHandlers, googleUid, validateData };
