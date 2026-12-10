'use strict';

(function (root) {
    const PRODUCT_IDS = ['gold_300', 'gold_2000', 'gold_5000'];

    function createBillingCatalog(capacitor, onState, onError) {
        const plugin = capacitor && capacitor.DEBUG === true &&
            capacitor.getPlatform?.() === 'android' ? capacitor.Plugins?.GameBillingCatalog : null;
        if (!plugin || typeof plugin.queryProducts !== 'function') return null;

        let busy = false;
        return {
            async query() {
                if (busy) return;
                busy = true;
                onState('loading');
                try {
                    const result = await plugin.queryProducts();
                    if (!result || !Array.isArray(result.products) || result.products.length !== PRODUCT_IDS.length) {
                        throw new Error('Invalid product response.');
                    }
                    const products = PRODUCT_IDS.map(id => {
                        const matches = result.products.filter(product => product && product.productId === id);
                        if (matches.length !== 1 || typeof matches[0].available !== 'boolean' ||
                            (matches[0].available && (typeof matches[0].price !== 'string' || !matches[0].price.trim()))) {
                            throw new Error('Invalid product response.');
                        }
                        return matches[0];
                    });
                    onState('ready', products);
                } catch (error) {
                    onError(error);
                    onState('error');
                } finally {
                    busy = false;
                }
            }
        };
    }

    if (typeof module !== 'undefined' && module.exports) module.exports = { createBillingCatalog };
    else root.GameBillingCatalog = { createBillingCatalog };
})(globalThis);
