/* global module */
// Preview coordinates live only for the lifetime of the selected panel/font.
(function(root) {
    'use strict';

    function interpolate(definition, a, b, t) {
        const result = {};
        for (const tag of definition.axes) {
            if (a[tag] == null && b[tag] == null) continue;
            const start = a[tag] ?? definition.defaults[tag];
            const end = b[tag] ?? definition.defaults[tag];
            result[tag] = Number((start + (end - start) * t).toFixed(5));
        }
        return result;
    }

    function mount({ container, definition, preview, current, commit, fetchInstances }) {
        const tools = document.createElement('div');
        tools.className = 'axis-tools';
        tools.innerHTML = `
            <div class="instance-controls"></div>
            <details>
                <summary>Animate axes</summary>
                <div class="axis-actions">
                    <button type="button" data-set="a">Set A</button>
                    <button type="button" data-set="b">Set B</button>
                    <button type="button" class="axis-play">Play</button>
                </div>
                <output></output>
                <input class="axis-mix" type="range" min="0" max="100" value="0" aria-label="Blend from A to B">
                <div class="axis-actions">
                    <button type="button" class="axis-use" disabled>Use blend</button>
                    <button type="button" class="axis-cancel" disabled>Cancel</button>
                </div>
            </details>`;
        container.prepend(tools);
        const find = selector => tools.querySelector(selector);
        const instances = find('.instance-controls');
        function showInstances(entries) {
            const presets = entries.filter(item => definition.axes.some(tag => Number.isFinite(item.coordinates[tag])));
            if (!presets.length) {
                instances.textContent = 'No named instances in this font file.';
                return;
            }
            const select = document.createElement('select');
            select.setAttribute('aria-label', 'Named instance');
            select.add(new window.Option('Named instances…', ''));
            presets.forEach((item, index) => {
                const suffix = item.fontStyle === 'italic' && !/italic/i.test(item.name) ? ' · Italic' : '';
                select.add(new window.Option(item.name + suffix, String(index)));
            });
            select.addEventListener('change', () => {
                const item = presets[select.value];
                if (!item) return;
                cancel();
                commit(item.coordinates, item.fontStyle || 'normal');
                select.value = '';
            });
            instances.replaceChildren(select);
        }
        if (definition.instances?.length) showInstances(definition.instances);
        else if (fetchInstances) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Find named instances';
            button.addEventListener('click', async () => {
                button.disabled = true;
                button.textContent = 'Reading font…';
                try {
                    const loaded = await fetchInstances();
                    if (!loaded) { button.disabled = false; button.textContent = 'Find named instances'; return; }
                    definition.instances = loaded;
                    if (tools.isConnected) showInstances(definition.instances);
                } catch (_) {
                    button.disabled = false;
                    button.textContent = 'Could not read instances · Retry';
                }
            });
            instances.append(button);
        }

        const mix = find('.axis-mix');
        const play = find('.axis-play');
        const output = find('output');
        const use = find('.axis-use');
        const undo = find('.axis-cancel');
        const tag = definition.axes.includes('wght') ? 'wght' : definition.axes[0];
        const ends = { a: { [tag]: definition.ranges[tag][0] }, b: { [tag]: definition.ranges[tag][1] } };
        let frame = 0;
        let original;
        let blended;
        function describe() {
            const describeEnd = values => Object.entries(values).map(([key, value]) => key + ' ' + value).join(', ') || 'Defaults';
            output.textContent = 'A · ' + describeEnd(ends.a) + ' → B · ' + describeEnd(ends.b);
        }
        function pause() {
            cancelAnimationFrame(frame);
            frame = 0;
            play.textContent = 'Play';
        }
        function cancel() {
            pause();
            if (original !== undefined) preview.style.fontVariationSettings = original;
            original = undefined;
            use.disabled = undo.disabled = true;
            mix.value = '0';
        }
        function paint() {
            if (original === undefined) original = preview.style.fontVariationSettings;
            blended = interpolate(definition, ends.a, ends.b, Number(mix.value) / 100);
            preview.style.fontVariationSettings = buildAllAxisSettings({ variableAxes: blended }).join(', ') || 'normal';
            use.disabled = undo.disabled = false;
        }
        tools.querySelectorAll('[data-set]').forEach(button => {
            button.addEventListener('click', () => {
                cancel();
                ends[button.dataset.set] = { ...current() };
                describe();
            });
        });
        mix.addEventListener('input', () => { pause(); paint(); });
        play.addEventListener('click', () => {
            if (frame) return pause();
            const offset = Math.acos(1 - Number(mix.value) / 50);
            let start;
            function tick(now) {
                if (!tools.isConnected || document.hidden) return cancel();
                start ??= now;
                mix.value = String(50 - 50 * Math.cos(offset + (now - start) * Math.PI / 2000));
                paint();
                frame = requestAnimationFrame(tick);
            }
            play.textContent = 'Pause';
            frame = requestAnimationFrame(tick);
        });
        use.addEventListener('click', () => { cancel(); commit(blended); });
        undo.addEventListener('click', cancel);
        find('details').addEventListener('toggle', event => { if (!event.target.open) cancel(); });
        describe();
        return cancel;
    }

    root.AFFOAxisPreview = { interpolate, mount };
    if (typeof module !== 'undefined' && module.exports) module.exports = root.AFFOAxisPreview;
})(globalThis);
