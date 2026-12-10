'use strict';

const { createHash, randomUUID } = require('node:crypto');
const { PurchaseError } = require('./purchase');

const SAVE_KEYS = ['progress', 'career', 'dailyRecruitAd'];
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const INITIAL_GOLD = 600;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function validateAccount(account) {
    const validHash = value => value === null || (typeof value === 'string' && /^[a-f0-9]{64}$/.test(value));
    if (!account || !Number.isSafeInteger(account.gold) || account.gold < 0 ||
        !Number.isSafeInteger(account.goldDebt) || account.goldDebt < 0 ||
        !Number.isSafeInteger(account.saveRevision) || account.saveRevision < 0 ||
        (account.gold > 0 && account.goldDebt > 0) ||
        !validHash(account.initialLegacyHash) || !validHash(account.conflictingLegacyHash) ||
        (account.conflictingLegacyHash !== null &&
            account.initialLegacyHash === account.conflictingLegacyHash) ||
        (account.conflictingLegacyHash === null
            ? account.conflictId !== null
            : typeof account.conflictId !== 'string' || !UUID_PATTERN.test(account.conflictId))) {
        throw new PurchaseError('failed-precondition', 'Account data is unavailable.');
    }
}

function prepareLegacySnapshot(legacy) {
    if (legacy === null) return null;
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy) ||
        Object.keys(legacy).some(key => !SAVE_KEYS.includes(key))) {
        throw new PurchaseError('invalid-argument', 'Invalid legacy snapshot.');
    }

    const snapshot = {};
    for (const key of SAVE_KEYS) {
        const value = legacy[key];
        if (value !== undefined && value !== null && typeof value !== 'string') {
            throw new PurchaseError('invalid-argument', 'Invalid legacy snapshot.');
        }
        snapshot[key] = value == null ? null : value;
    }
    if (Object.values(snapshot).every(value => value === null)) return null;

    const encoded = JSON.stringify(snapshot);
    if (Buffer.byteLength(encoded, 'utf8') > MAX_SNAPSHOT_BYTES) {
        throw new PurchaseError('invalid-argument', 'Legacy snapshot is too large.');
    }

    let gold = INITIAL_GOLD;
    if (snapshot.progress !== null) {
        let progress;
        try {
            progress = JSON.parse(snapshot.progress);
        } catch (error) {
            throw new PurchaseError('invalid-argument', 'Invalid legacy progress.');
        }
        if (!progress || progress.version !== 1 || !Number.isSafeInteger(progress.gold) || progress.gold < 0) {
            throw new PurchaseError('invalid-argument', 'Invalid legacy progress.');
        }
        gold = progress.gold;
    }
    return {
        snapshot,
        gold,
        hash: createHash('sha256').update(encoded, 'utf8').digest('hex')
    };
}

function createAccountStore(db) {
    function accountReference(uid) {
        if (typeof uid !== 'string' || !uid || uid.includes('/')) {
            throw new PurchaseError('invalid-argument', 'Invalid account.');
        }
        return db.collection('accounts').doc(uid);
    }

    async function readBackup(transaction, accountRef, hash) {
        if (hash === null) return null;
        if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) {
            throw new PurchaseError('failed-precondition', 'Account backup is invalid.');
        }
        const backup = await transaction.get(accountRef.collection('legacyBackups').doc(hash));
        if (!backup.exists) throw new PurchaseError('failed-precondition', 'Account backup is unavailable.');
        const snapshot = Object.fromEntries(SAVE_KEYS.map(key => [key, backup.data()[key]]));
        let prepared;
        try {
            prepared = prepareLegacySnapshot(snapshot);
        } catch (error) {
            if (error instanceof PurchaseError) {
                throw new PurchaseError('failed-precondition', 'Account backup is invalid.');
            }
            throw error;
        }
        if (!prepared || prepared.hash !== hash) {
            throw new PurchaseError('failed-precondition', 'Account backup is invalid.');
        }
        return prepared.snapshot;
    }

    return {
        async initialize({ uid, legacy }) {
            const accountRef = accountReference(uid);
            const prepared = prepareLegacySnapshot(legacy);
            const backupRef = prepared && accountRef.collection('legacyBackups').doc(prepared.hash);
            const newConflictId = randomUUID();
            return db.runTransaction(async transaction => {
                const account = await transaction.get(accountRef);
                const backup = backupRef ? await transaction.get(backupRef) : null;
                if (account.exists) validateAccount(account.data());
                if (!account.exists) {
                    if (backup && backup.exists) {
                        throw new PurchaseError('failed-precondition', 'A backup exists without its account.');
                    }
                    const gold = prepared ? prepared.gold : INITIAL_GOLD;
                    if (prepared) {
                        transaction.create(backupRef, { ...prepared.snapshot, createdAt: new Date() });
                    }
                    transaction.create(accountRef, {
                        gold,
                        goldDebt: 0,
                        saveRevision: 0,
                        initialLegacyHash: prepared ? prepared.hash : null,
                        conflictingLegacyHash: null,
                        conflictId: null,
                        createdAt: new Date()
                    });
                    return { balance: gold, debt: 0, created: true, conflict: false, requiresRestore: false };
                }
                const { gold, initialLegacyHash, conflictingLegacyHash } = account.data();
                const isKnown = prepared && (prepared.hash === initialLegacyHash ||
                    prepared.hash === conflictingLegacyHash);
                if (isKnown && !backup.exists) {
                    throw new PurchaseError('failed-precondition', 'Account backup is unavailable.');
                }
                if (prepared && !isKnown) {
                    if (conflictingLegacyHash) {
                        throw new PurchaseError('failed-precondition', 'Resolve the existing save conflict first.');
                    }
                    if (!backup.exists) {
                        transaction.create(backupRef, { ...prepared.snapshot, createdAt: new Date() });
                    }
                    transaction.update(accountRef, {
                        conflictingLegacyHash: prepared.hash,
                        conflictId: newConflictId,
                        lastResolution: null
                    });
                }
                const conflictId = conflictingLegacyHash ? account.data().conflictId
                    : prepared && !isKnown ? newConflictId : null;
                return {
                    balance: gold,
                    debt: account.data().goldDebt,
                    created: false,
                    conflict: conflictId !== null,
                    ...(conflictId ? { conflictId } : {}),
                    requiresRestore: Boolean(!prepared && initialLegacyHash)
                };
            });
        },

        async getActiveSave({ uid }) {
            const accountRef = accountReference(uid);
            return db.runTransaction(async transaction => {
                const account = await transaction.get(accountRef);
                if (!account.exists) throw new PurchaseError('failed-precondition', 'Account is unavailable.');
                const data = account.data();
                validateAccount(data);
                if (data.conflictId !== null) {
                    throw new PurchaseError('failed-precondition', 'Resolve the save conflict first.');
                }
                return {
                    balance: data.gold,
                    debt: data.goldDebt,
                    snapshot: await readBackup(transaction, accountRef, data.initialLegacyHash)
                };
            });
        },

        async getSaveForUpdate({ uid }) {
            const accountRef = accountReference(uid);
            return db.runTransaction(async transaction => {
                const account = await transaction.get(accountRef);
                if (!account.exists) throw new PurchaseError('failed-precondition', 'Account is unavailable.');
                const data = account.data();
                validateAccount(data);
                if (data.conflictId !== null) {
                    throw new PurchaseError('failed-precondition', 'Resolve the save conflict first.');
                }
                return {
                    balance: data.gold,
                    debt: data.goldDebt,
                    revision: data.saveRevision,
                    snapshot: await readBackup(transaction, accountRef, data.initialLegacyHash)
                };
            });
        },

        async saveProgress({ uid, snapshot, expectedRevision, requestId }) {
            const accountRef = accountReference(uid);
            if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
                typeof requestId !== 'string' || !UUID_PATTERN.test(requestId)) {
                throw new PurchaseError('invalid-argument', 'Invalid save request.');
            }
            const prepared = prepareLegacySnapshot(snapshot);
            if (!prepared || prepared.snapshot.progress === null) {
                throw new PurchaseError('invalid-argument', 'Progress is required.');
            }
            const backupRef = accountRef.collection('legacyBackups').doc(prepared.hash);
            const newConflictId = randomUUID();
            return db.runTransaction(async transaction => {
                const [account, backup] = await Promise.all([
                    transaction.get(accountRef), transaction.get(backupRef)
                ]);
                if (!account.exists) throw new PurchaseError('failed-precondition', 'Account is unavailable.');
                const data = account.data();
                validateAccount(data);
                if (data.conflictId !== null) {
                    if (data.conflictingLegacyHash === prepared.hash) {
                        await readBackup(transaction, accountRef, prepared.hash);
                        return { conflict: true, conflictId: data.conflictId, revision: data.saveRevision,
                            balance: data.gold, debt: data.goldDebt };
                    }
                    throw new PurchaseError('failed-precondition', 'Resolve the save conflict first.');
                }
                if (data.lastSave?.requestId === requestId) {
                    if (data.lastSave.expectedRevision !== expectedRevision || data.lastSave.hash !== prepared.hash ||
                        data.initialLegacyHash !== prepared.hash || data.saveRevision !== expectedRevision + 1) {
                        throw new PurchaseError('failed-precondition', 'Save request does not match the previous attempt.');
                    }
                    await readBackup(transaction, accountRef, prepared.hash);
                    return { revision: data.saveRevision, balance: data.gold, debt: data.goldDebt };
                }
                if (data.saveRevision !== expectedRevision) {
                    if (expectedRevision < data.saveRevision && prepared.hash !== data.initialLegacyHash) {
                        if (!Number.isSafeInteger(data.saveRevision + 1)) {
                            throw new PurchaseError('failed-precondition', 'Save revision exceeds supported limits.');
                        }
                        await readBackup(transaction, accountRef, data.initialLegacyHash);
                        if (backup.exists) {
                            await readBackup(transaction, accountRef, prepared.hash);
                        } else {
                            transaction.create(backupRef, { ...prepared.snapshot, createdAt: new Date() });
                        }
                        transaction.update(accountRef, {
                            conflictingLegacyHash: prepared.hash,
                            conflictId: newConflictId,
                            lastResolution: null
                        });
                        return { conflict: true, conflictId: newConflictId, revision: data.saveRevision,
                            balance: data.gold, debt: data.goldDebt };
                    }
                    throw new PurchaseError('failed-precondition', 'Save has changed on another device.');
                }
                if (prepared.gold !== data.gold) {
                    throw new PurchaseError('failed-precondition', 'Save balance does not match the account.');
                }
                if (!Number.isSafeInteger(expectedRevision + 1)) {
                    throw new PurchaseError('failed-precondition', 'Save revision exceeds supported limits.');
                }
                await readBackup(transaction, accountRef, data.initialLegacyHash);
                if (backup.exists) {
                    await readBackup(transaction, accountRef, prepared.hash);
                } else {
                    transaction.create(backupRef, { ...prepared.snapshot, createdAt: new Date() });
                }
                const revision = expectedRevision + 1;
                transaction.update(accountRef, {
                    initialLegacyHash: prepared.hash,
                    saveRevision: revision,
                    lastSave: { requestId, expectedRevision, hash: prepared.hash },
                    lastResolution: null
                });
                return { revision, balance: data.gold, debt: data.goldDebt };
            });
        },

        async getConflict({ uid, conflictId }) {
            const accountRef = accountReference(uid);
            if (typeof conflictId !== 'string' || !UUID_PATTERN.test(conflictId)) {
                throw new PurchaseError('invalid-argument', 'Invalid conflict.');
            }
            return db.runTransaction(async transaction => {
                const account = await transaction.get(accountRef);
                if (!account.exists) throw new PurchaseError('failed-precondition', 'Account is unavailable.');
                const data = account.data();
                validateAccount(data);
                if (data.conflictId !== conflictId) {
                    throw new PurchaseError('failed-precondition', 'Save conflict has changed.');
                }
                const [original, incoming] = await Promise.all([
                    readBackup(transaction, accountRef, data.initialLegacyHash),
                    readBackup(transaction, accountRef, data.conflictingLegacyHash)
                ]);
                return { conflictId, balance: data.gold, debt: data.goldDebt, original, incoming };
            });
        },

        async resolveConflict({ uid, conflictId, choice }) {
            const accountRef = accountReference(uid);
            if (typeof conflictId !== 'string' || !UUID_PATTERN.test(conflictId) ||
                !['original', 'incoming'].includes(choice)) {
                throw new PurchaseError('invalid-argument', 'Invalid conflict choice.');
            }
            return db.runTransaction(async transaction => {
                const account = await transaction.get(accountRef);
                if (!account.exists) throw new PurchaseError('failed-precondition', 'Account is unavailable.');
                const data = account.data();
                validateAccount(data);
                const replay = data.conflictId === null && data.lastResolution?.conflictId === conflictId &&
                    data.lastResolution.choice === choice;
                if (data.conflictId !== conflictId && !replay) {
                    throw new PurchaseError('failed-precondition', 'Save conflict has changed.');
                }
                if (replay && data.lastResolution.selectedHash !== data.initialLegacyHash) {
                    throw new PurchaseError('failed-precondition', 'Account resolution is invalid.');
                }
                const hash = replay ? data.lastResolution.selectedHash
                    : choice === 'original' ? data.initialLegacyHash : data.conflictingLegacyHash;
                const snapshot = await readBackup(transaction, accountRef, hash);
                if (!replay) {
                    const revision = data.saveRevision + 1;
                    if (!Number.isSafeInteger(revision)) {
                        throw new PurchaseError('failed-precondition', 'Save revision exceeds supported limits.');
                    }
                    transaction.update(accountRef, {
                        initialLegacyHash: hash,
                        saveRevision: revision,
                        lastSave: null,
                        conflictingLegacyHash: null,
                        conflictId: null,
                        lastResolution: { conflictId, choice, selectedHash: hash }
                    });
                }
                return { balance: data.gold, debt: data.goldDebt, snapshot };
            });
        }
    };
}

module.exports = { createAccountStore };
