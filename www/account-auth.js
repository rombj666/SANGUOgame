'use strict';

(function (root) {
    function createAccountAuth(capacitor, onState, onError) {
        const plugin = capacitor && capacitor.DEBUG === true &&
            capacitor.getPlatform?.() === 'android' ? capacitor.Plugins?.GameAuth : null;
        if (!plugin || typeof plugin.getCurrentUser !== 'function' ||
            typeof plugin.signInWithGoogle !== 'function') return null;

        let busy = false;
        async function run(method) {
            if (busy) return;
            busy = true;
            onState('loading');
            try {
                const result = await plugin[method]();
                if (!result || typeof result.signedIn !== 'boolean' ||
                    (result.signedIn && (typeof result.uid !== 'string' || !result.uid))) {
                    throw new Error('Invalid sign-in response.');
                }
                onState(result.signedIn ? 'signedIn' : 'signedOut');
            } catch (error) {
                onError(error);
                onState('error');
            } finally {
                busy = false;
            }
        }

        return {
            refresh: () => run('getCurrentUser'),
            signIn: () => run('signInWithGoogle')
        };
    }

    if (typeof module !== 'undefined' && module.exports) module.exports = { createAccountAuth };
    else root.GameAccountAuth = { createAccountAuth };
})(globalThis);
