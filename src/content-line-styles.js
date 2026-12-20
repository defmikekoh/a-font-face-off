// Line Change owns one stylesheet per document. Only generated tokens enter
// selectors. CSSOM validates individual values, including page-derived guards.
globalThis.AFFOLineStyles = (() => {
    'use strict';
    const marker = 'data-affo-lc';
    const active = 'data-affo-lc-active';

    function declarations(config, runtime) {
        const props = runtime.buildInlineFontProperties(config);
        if (config.fontColor) props.color = config.fontColor;
        const box = {};
        for (const key of ['font-family', 'font-size', 'line-height']) {
            if (props[key]) box[key] = props[key];
        }
        return { props, box };
    }

    function setValues(style, props) {
        for (const [name, value] of Object.entries(props)) {
            // Invalid edits must not leave the previous replacement in force.
            style.removeProperty(name);
            style.setProperty(name, value, 'important');
        }
    }

    function create(rules, runtime) {
        const targets = new Map();
        for (const [index, { source, target }] of rules.entries()) {
            const key = source.toLowerCase();
            targets.set(key, {
                index, config: target, ...declarations(target, runtime)
            });
        }
        // A single source may appear with different emoji prefixes and tails.
        // Share a declaration per distinct stack and update it with its source.
        function withStack(base, stack) {
            const tokens = stack.tokens.slice();
            tokens[stack.index] = base.props['font-family'];
            const family = tokens.join(', ');
            return {
                props: { ...base.props, 'font-family': family },
                box: { ...base.box, 'font-family': family }
            };
        }

        function forStack(key, stack) {
            const base = targets.get(key);
            if (!base || !stack.index) return base;
            const id = stack.tokens.join(', ');
            const variants = base.variants ??= new Map();
            if (!variants.has(id)) {
                variants.set(id, {
                    base, stack, index: base.index + '-' + variants.size,
                    get config() { return base.config; },
                    ...withStack(base, stack)
                });
            }
            return variants.get(id);
        }

        const guards = new Map();
        const declarationsByToken = new Map();
        let node;
        let sheet;
        let layer;
        let inline = runtime.shouldUseInlineApply();
        let hasExceptions = false;

        function addRule(token, props) {
            if (declarationsByToken.has(token)) return;
            const selector = `:is(:root,#affo-lc)[${active}] [${marker}~="${token}"]`;
            const index = layer.insertRule(selector + ' {}', layer.cssRules.length);
            const style = layer.cssRules[index].style;
            setValues(style, props);
            declarationsByToken.set(token, style);
        }

        function paint(element, { props, target, box, guard: protection }) {
            // The CSS path cannot outrank page-owned inline !important. Use
            // the original inline writer for exceptions and per-owner scaling.
            if (inline || target?.config.fontSizeScale != null ||
                (element.hasAttribute('style') && Object.keys(props).some(key =>
                    element.style.getPropertyPriority(key) === 'important'))) {
                hasExceptions = true;
                return null;
            }
            const shared = target && (box ? target.box : target.props);
            let guard;
            if (protection) {
                const key = JSON.stringify(protection);
                guard = guards.get(key);
                if (!guard) {
                    // Bound growth on pages with continuously varying styles.
                    if (guards.size >= 128) {
                        hasExceptions = true;
                        return null;
                    }
                    guard = 'g' + guards.size;
                    guards.set(key, guard);
                }
            }
            if (!node) {
                node = document.createElement('style');
                // Important declarations in the first layer outrank later author layers.
                (document.head || document.documentElement).prepend(node);
                sheet = node.sheet;
                if (!sheet) {
                    inline = true;
                    return null;
                }
                sheet.insertRule('@layer affo-text {}', 0);
                layer = sheet.cssRules[0];
                document.documentElement.setAttribute(active, '');
            }
            let token = '';
            if (shared && Object.keys(shared).length) {
                token = (box ? 'b' : 'r') + target.index;
                addRule(token, shared);
            }
            if (guard) {
                addRule(guard, protection);
                token = token ? token + ' ' + guard : guard;
            }
            if (token) element.setAttribute(marker, token);
            return token;
        }

        // Replacing values for the same properties keeps the inheritance
        // guards valid. Source order can change when the popup edits a rule.
        function update(next) {
            if (!sheet || node.sheet !== sheet || hasExceptions || next.length !== targets.size ||
                runtime.shouldUseInlineApply()) return false;
            const edits = new Map();
            for (const { source, target } of next) {
                const previous = targets.get(source.toLowerCase());
                if (!previous || edits.has(previous) || target.fontSizeScale != null ||
                    previous.config.fontSizeScale != null) return false;
                const values = declarations(target, runtime);
                if (Object.keys(previous.props).length !== Object.keys(values.props).length ||
                    Object.keys(previous.props).some(key => !(key in values.props))) return false;
                edits.set(previous, { config: target, ...values });
            }
            for (const [entry, values] of edits) {
                if (Object.keys(entry.props).every(key => entry.props[key] === values.props[key])) continue;
                Object.assign(entry, values);
                updateRules(entry);
                entry.variants?.forEach(variant => {
                    Object.assign(variant, withStack(entry, variant.stack));
                    updateRules(variant);
                });
            }
            return true;
        }

        function updateRules(entry) {
            for (const [token, props] of [['r' + entry.index, entry.props], ['b' + entry.index, entry.box]]) {
                const style = declarationsByToken.get(token);
                if (style) setValues(style, props);
            }
        }

        function clear(owners) {
            if (sheet) {
                document.documentElement.removeAttribute(active);
                // A page can clone a marked subtree before the next full scan.
                for (const element of document.querySelectorAll(`[${marker}]`)) {
                    if (!owners.has(element)) element.removeAttribute(marker);
                }
            }
            node?.remove();
        }
        return { targets, forStack, paint, update, clear };
    }

    return { create, marker };
})();
