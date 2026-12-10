'use strict';

const { createHash } = require('node:crypto');
const { PurchaseError } = require('./purchase');

async function reconcileVoidedPurchases({ play, store, startTime, endTime }) {
    let pageToken;
    let count = 0;
    const seen = new Set();
    do {
        const page = await play.listVoidedPurchases({ startTime, endTime, pageToken });
        if (!page || typeof page !== 'object' || Array.isArray(page) ||
            (page.voidedPurchases !== undefined && !Array.isArray(page.voidedPurchases)) ||
            (page.tokenPagination !== undefined &&
                (!page.tokenPagination || typeof page.tokenPagination !== 'object' || Array.isArray(page.tokenPagination)))) {
            throw new PurchaseError('unavailable', 'Google Play returned an invalid refund page.');
        }
        for (const purchase of page.voidedPurchases || []) {
            if (!purchase || typeof purchase.purchaseToken !== 'string' || !purchase.purchaseToken ||
                purchase.purchaseToken.length > 4096 ||
                (purchase.voidedQuantity !== undefined && purchase.voidedQuantity !== 1)) {
                throw new PurchaseError('failed-precondition', 'Google Play returned an unsupported refund.');
            }
            const tokenHash = createHash('sha256').update(purchase.purchaseToken, 'utf8').digest('hex');
            await store.voidOnce({ tokenHash });
            count++;
        }
        const next = page.tokenPagination?.nextPageToken;
        if (next != null && (typeof next !== 'string' || !next || next.length > 4096 || seen.has(next))) {
            throw new PurchaseError('unavailable', 'Google Play returned invalid refund pagination.');
        }
        if (next) seen.add(next);
        pageToken = next || undefined;
        if (seen.size > 1000) throw new PurchaseError('resource-exhausted', 'Refund scan has too many pages.');
    } while (pageToken);
    return { processed: count };
}

module.exports = { reconcileVoidedPurchases };
