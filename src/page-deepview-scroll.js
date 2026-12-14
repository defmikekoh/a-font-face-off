// The Deep View mounts several closed menus during hydration. Each restores
// scrollTo(0, -parseInt(body.style.top || "0")) even when it never locked the
// body. Negative zero distinguishes that reset from navigation to (0, 0).
(() => {
    'use strict';
    if (document.readyState === 'complete') return;
    const original = window.scrollTo;
    const path = location.pathname;
    let active = true;
    function restore() {
        active = false;
        clearTimeout(timer);
        window.removeEventListener('load', restore);
        if (window.scrollTo === guarded) window.scrollTo = original;
    }
    function guarded(x, y) {
        if (active && location.pathname === path &&
            x === 0 && Object.is(y, -0) && window.scrollY > 0) return;
        return original.apply(this, arguments);
    }
    window.scrollTo = guarded;
    window.addEventListener('load', restore, { once: true });
    const timer = setTimeout(restore, 10000);
})();
