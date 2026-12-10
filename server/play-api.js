'use strict';

const { GoogleAuth } = require('google-auth-library');
const { PurchaseError } = require('./purchase');

const PACKAGE = 'com.chaosstudio.sanguotd';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

function createPlayApi(auth = new GoogleAuth({ scopes: [SCOPE] })) {
    function url(productId, token) {
        if (typeof productId !== 'string' || !/^gold_(300|2000|5000)$/.test(productId) ||
            typeof token !== 'string' || !token || token.length > 4096 || token === '.' || token === '..') {
            throw new PurchaseError('invalid-argument', 'Invalid purchase information.');
        }
        try {
            return `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}` +
                `/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(token)}`;
        } catch (error) {
            if (error instanceof URIError) throw new PurchaseError('invalid-argument', 'Invalid purchase information.');
            throw error;
        }
    }

    async function request(method, endpoint) {
        try {
            return await auth.request({ method, url: endpoint, timeout: 15000, retry: false, maxRedirects: 0 });
        } catch (error) {
            const status = error?.response?.status;
            if (status === 400 || status === 404 || status === 410) {
                throw new PurchaseError('failed-precondition', 'Google Play could not verify this purchase.');
            }
            console.error('Google Play purchase request failed.', { status: Number.isInteger(status) ? status : null });
            throw new PurchaseError('unavailable', 'Google Play is unavailable; retry the purchase verification.');
        }
    }

    return {
        async getPurchase(productId, token) {
            const response = await request('GET', url(productId, token));
            if (!response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
                throw new PurchaseError('unavailable', 'Google Play returned an invalid purchase response.');
            }
            return response.data;
        },
        async consumePurchase(productId, token) {
            await request('POST', `${url(productId, token)}:consume`);
        },
        async listVoidedPurchases({ startTime, endTime, pageToken }) {
            if (!Number.isSafeInteger(startTime) || !Number.isSafeInteger(endTime) ||
                startTime < 0 || startTime >= endTime ||
                (pageToken !== undefined && (typeof pageToken !== 'string' || !pageToken || pageToken.length > 4096))) {
                throw new PurchaseError('invalid-argument', 'Invalid refund scan range.');
            }
            const params = new URLSearchParams({
                startTime: String(startTime),
                endTime: String(endTime),
                type: '0',
                includeQuantityBasedPartialRefund: 'true',
                maxResults: '100'
            });
            if (pageToken !== undefined) params.set('token', pageToken);
            const endpoint = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}` +
                `/purchases/voidedpurchases?${params}`;
            const response = await request('GET', endpoint);
            if (!response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
                throw new PurchaseError('unavailable', 'Google Play returned an invalid refund response.');
            }
            return response.data;
        }
    };
}

module.exports = { createPlayApi };
