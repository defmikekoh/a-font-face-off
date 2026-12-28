/* AFFOFavorites: private UI state with explicit popup callbacks and live state getters. */
(function(root) {
'use strict';

const QUICK = 'Quick Pick';
const UNTAGGED = 'Untagged';
const POOLS = new Map([['Sroulette Serif', 'affoSubstackRouletteSerif'], ['Sroulette Sans', 'affoSubstackRouletteSans']]);
const BUILTINS = [...POOLS.keys(), QUICK];

function validTag(value, existing, initial = '') {
    return !!value && !['All', UNTAGGED, ...BUILTINS, ...existing.keys()]
        .some(tag => tag !== initial && tag.toLowerCase() === value.toLowerCase());
}

function readTags(data, order) {
    const valid = new Set(order);
    const members = names => new Set(Array.isArray(names) ? names.filter(name => valid.has(name)) : []);
    const result = new Map();
    for (const [tag, key] of POOLS) result.set(tag, members(data[key]));
    const stored = data.affoFavoriteTags;
    result.set(QUICK, members(stored?.quickPick ?? order.slice(0, 5)));
    for (const [tag, names] of Object.entries(stored?.custom || {})) {
        if (validTag(tag, result)) result.set(tag, members(names));
    }
    return result;
}

function create(popup) {
    let savedFavorites = {};
    let savedFavoritesOrder = [];
    function getSavedFavorites() { return savedFavorites; }
    function affoDebugLog() {
        if (globalThis.AFFO_DEBUG === true) console.log.apply(console, arguments);
    }

    function affoDebugWarn() {
        if (globalThis.AFFO_DEBUG === true) console.warn.apply(console, arguments);
    }

    // The same membership sets drive the sheet, list filters and bulk editor.
    let tags = readTags({}, []);
    let loadFilter = '';
    let editTag = '';
    let membersOnly = false;
    let saveDraft;
    const element = id => document.getElementById(id);

    function tagValues(changed) {
        const values = {
            affoFavoriteTags: {
                quickPick: [...tags.get(QUICK)],
                custom: Object.fromEntries([...tags].filter(([tag]) => !BUILTINS.includes(tag))
                    .map(([tag, members]) => [tag, [...members]]))
            }
        };

        for (const tag of changed) {
            if (POOLS.has(tag)) values[POOLS.get(tag)] = [...tags.get(tag)];
        }
        return values;
    }

    function storeTags(changed = []) {
        return browser.storage.local.set(tagValues(changed)).catch(error => {
            favoritesReady = null;
            console.error('Error saving tags:', error);
            popup.showCustomAlert('Could not save tags. Reopen Favorites to reload.');
        });
    }

    function memberships(name) {
        return [...tags.keys()].filter(tag => tags.get(tag).has(name));
    }

    function tagButton(text, action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = text;
        button.onclick = action;
        return button;
    }

    function renderFilters(position) {
        const bar = element('favorite-filters');
        if (loadFilter !== UNTAGGED && !tags.has(loadFilter)) loadFilter = '';
        bar.replaceChildren();
        for (const tag of ['', QUICK, ...POOLS.keys(), UNTAGGED, ...[...tags.keys()].filter(t => !BUILTINS.includes(t))]) {
            const button = tagButton(tag || 'All', () => {
                loadFilter = tag;
                for (const chip of bar.children) chip.setAttribute('aria-pressed', String(chip === button));
                renderFavoritesPopupList(position, element('favorites-search').value);
                element('favorites-popup-list').parentElement.scrollTop = 0;
            });
            button.setAttribute('aria-pressed', String(tag === loadFilter));
            bar.append(button);
        }
    }

    function renderTagControls() {
        const select = element('manage-tag');
        if (!tags.has(editTag)) {
            editTag = '';
            membersOnly = false;
        }
        select.replaceChildren();
        for (const tag of ['', ...tags.keys()]) {
            const option = document.createElement('option');
            option.value = tag;
            option.textContent = tag ? tag + ' (' + tags.get(tag).size + ')' : 'All favorites';
            select.append(option);
        }
        select.value = editTag;
        element('tag-options').hidden = !editTag;
        element('members-only').checked = membersOnly;
        element('rename-tag').hidden = element('delete-tag').hidden = BUILTINS.includes(editTag);
    }

    function refreshEditor() {
        renderTagControls();
        renderEditFavoritesList(element('edit-favorites-search').value);
    }

    function newTagInput(container, existing, submit, initial = '') {
        const input = document.createElement('input');
        input.placeholder = 'Tag name';
        input.setAttribute('aria-label', 'Tag name');
        input.value = initial;
        const button = tagButton(initial ? 'Rename' : 'Add', () => {
            const value = input.value.trim();
            if (!validTag(value, existing, initial)) {
                input.setCustomValidity('Enter a unique tag name.');
                input.reportValidity();
                return;
            }
            submit(value);
            input.value = '';
        });
        input.oninput = () => input.setCustomValidity('');
        input.onkeydown = event => {
            if (event.key === 'Enter') {
                event.preventDefault();
                button.click();
            }
        };
        container.replaceChildren(input, button);
        return input;
    }

    function manageTagName(initial = '') {
        const dialog = element('tag-name-dialog');
        const input = newTagInput(element('tag-name-form'), tags, value => {
            const members = tags.get(initial) || new Set();
            tags.delete(initial);
            tags.set(value, members);
            editTag = value;
            membersOnly = false;
            storeTags();
            dialog.close();
            refreshEditor();
        }, initial);
        dialog.showModal();
        input.focus();
    }

    function openTags(name, saving, onDone) {
        const sheet = element('favorite-tag-sheet');
        const selected = saving && saveDraft ? new Set(saveDraft.selected) : new Set(memberships(name));
        const choices = new Set([...tags.keys(), ...(saving && saveDraft ? saveDraft.created : [])]);
        element('tag-sheet-title').textContent = name || 'New favorite';
        const list = element('favorite-tag-choices');
        list.replaceChildren();
        function addChoice(tag) {
            const label = document.createElement('label');
            const check = document.createElement('input');
            check.type = 'checkbox';
            check.checked = selected.has(tag);
            check.onchange = () => check.checked ? selected.add(tag) : selected.delete(tag);
            label.append(check, tag);
            list.append(label);
        }
        choices.forEach(addChoice);
        newTagInput(element('sheet-new-tag'), choices, value => {
            choices.add(value);
            selected.add(value);
            addChoice(value);
            list.scrollTop = list.scrollHeight;
        });
        element('tag-sheet-done').onclick = async () => {
            const created = [...choices].filter(tag => !tags.has(tag));
            sheet.close();
            if (saving) {
                saveDraft = { selected, created };
                element('save-tags').textContent = 'Tags (' + selected.size + ')';
                return;
            }
            const changed = applyTags(name, { selected, created });
            await storeTags(changed);
            onDone();
        };
        sheet.showModal();
    }

    function applyTags(name, draft) {
        for (const tag of draft.created) tags.set(tag, new Set());
        const changed = [];
        for (const [tag, members] of tags) {
            if (members.has(name) === draft.selected.has(tag)) continue;
            if (draft.selected.has(tag)) members.add(name);
            else members.delete(name);
            changed.push(tag);
        }
        return changed;
    }

    function bindTagHold(node, open) {
        let timer, start, held;
        const cancel = () => globalThis.clearTimeout(timer);
        node.onpointerdown = event => {
            held = false;
            if (event.button !== 0 || event.target.closest('button')) return;
            start = event;
            timer = globalThis.setTimeout(() => {
                held = true;
                open();
            }, 450);
        };
        node.onpointermove = event => {
            if (start && Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) > 10) cancel();
        };
        node.onpointerup = node.onpointercancel = node.onpointerleave = cancel;
        node.oncontextmenu = event => {
            event.preventDefault();
            cancel();
            if (!held) {
                held = true;
                open();
            }
        };
        node.addEventListener('click', event => {
            if (held) event.stopImmediatePropagation();
            held = false;
        }, true);
    }

    function setupTags() {
        element('save-tags').onclick = () => openTags(element('save-modal-name').value.trim(), true);
        element('tag-sheet-cancel').onclick = () => element('favorite-tag-sheet').close();
        element('tag-name-cancel').onclick = () => element('tag-name-dialog').close();
        element('manage-tag').onchange = event => {
            editTag = event.target.value;
            membersOnly = false;
            refreshEditor();
        };
        element('members-only').onchange = event => {
            membersOnly = event.target.checked;
            refreshEditor();
        };
        element('add-tag').onclick = () => manageTagName();
        element('rename-tag').onclick = () => manageTagName(editTag);
        element('delete-tag').onclick = async () => {
            if (!await popup.showCustomConfirm('Delete tag “' + editTag + '”? Favorites will be kept.')) return;
            tags.delete(editTag);
            membersOnly = false;
            storeTags();
            refreshEditor();
        };
    }

    // ── Storage ─────────────────────────────────────────────────────────────────

    let favoritesReady;
    function loadFavoritesFromStorage() {
        if (!favoritesReady) favoritesReady = readFavorites();
        return favoritesReady;
    }

    async function getPoolData() {
        const [, data] = await Promise.all([
            loadFavoritesFromStorage(),
            browser.storage.local.get(['affoSubstackRoulette', 'affoSubstackRouletteSerif', 'affoSubstackRouletteSans'])
        ]);
        return { ...data, affoFavorites: savedFavorites };
    }

    function readFavorites() {
        return browser.storage.local.get(['affoFavorites', 'affoFavoritesOrder', 'affoFavoriteTags', ...POOLS.values()]).then(result => {
            if (!result.affoFavorites) {
                tags = readTags(result, []);
                savedFavorites = {};
                savedFavoritesOrder = [];
                return;
            }

            const rawFavorites = result.affoFavorites || {};
            const rawOrder = Array.isArray(result.affoFavoritesOrder) ? result.affoFavoritesOrder : Object.keys(rawFavorites);
            const sanitized = sanitizeFavoritesMapForStorage(rawFavorites);
            const cleanedOrder = [...new Set([...rawOrder, ...Object.keys(sanitized.favorites)])].filter(name => Object.hasOwn(sanitized.favorites, name));

            savedFavorites = sanitized.favorites;
            savedFavoritesOrder = cleanedOrder;
            tags = readTags(result, cleanedOrder);

            if (sanitized.changed || !arraysEqual(rawOrder, cleanedOrder)) {
                return browser.storage.local.set({
                    affoFavorites: sanitized.favorites,
                    affoFavoritesOrder: cleanedOrder
                });
            }
        }).catch(error => {
            favoritesReady = null;
            console.error('Error loading favorites:', error);
            savedFavorites = {};
            savedFavoritesOrder = [];
        });
    }

    function saveFavoritesToStorage(changed = []) {
        const sanitized = sanitizeFavoritesMapForStorage(savedFavorites);
        savedFavorites = sanitized.favorites;

        // Keep order aligned to existing keys
        const cleaned = savedFavoritesOrder.filter(name => savedFavorites[name] !== undefined);
        savedFavoritesOrder = cleaned;
        return browser.storage.local.set({
            affoFavorites: savedFavorites,
            affoFavoritesOrder: cleaned,
            ...tagValues(changed)
        }).catch(error => {
            console.error('Error saving favorites:', error);
        });
    }

    // ── Helpers ─────────────────────────────────────────────────────────────────

    // Resilient membership check for arrays, Sets, or object maps
    function hasInCollection(coll, item) {
        if (!coll) return false;
        if (Array.isArray(coll)) return coll.indexOf(item) !== -1;
        if (typeof coll.has === 'function') return coll.has(item);
        if (typeof coll.includes === 'function') return coll.includes(item);
        if (typeof coll === 'object') return !!coll[item];
        return false;
    }

    function sanitizeFavoriteConfigForStorage(rawConfig) {
        if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) return null;
        const config = { ...rawConfig };
        if (Object.prototype.hasOwnProperty.call(config, 'fontFaceRule')) {
            delete config.fontFaceRule;
        }
        if (Object.prototype.hasOwnProperty.call(config, 'css2Url')) {
            delete config.css2Url;
        }
        if (Object.prototype.hasOwnProperty.call(config, '_css2Url')) {
            delete config._css2Url;
        }
        return config;
    }

    function sanitizeFavoritesMapForStorage(rawFavorites) {
        if (!rawFavorites || typeof rawFavorites !== 'object' || Array.isArray(rawFavorites)) {
            return { favorites: {}, changed: !!rawFavorites };
        }
        let changed = false;
        const favorites = {};
        Object.entries(rawFavorites).forEach(([name, rawConfig]) => {
            const sanitized = sanitizeFavoriteConfigForStorage(rawConfig);
            if (!sanitized) {
                changed = true;
                return;
            }
            if (Object.prototype.hasOwnProperty.call(rawConfig, 'fontFaceRule') ||
                Object.prototype.hasOwnProperty.call(rawConfig, 'css2Url') ||
                Object.prototype.hasOwnProperty.call(rawConfig, '_css2Url')) {
                changed = true;
            }
            favorites[name] = sanitized;
        });
        return { favorites, changed };
    }

    function arraysEqual(a, b) {
        if (!Array.isArray(a) || !Array.isArray(b)) return false;
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (a[i] !== b[i]) return false;
        }
        return true;
    }

    function getOrderedFavoriteNames() {
        return (Array.isArray(savedFavoritesOrder) && savedFavoritesOrder.length)
            ? savedFavoritesOrder.filter(n => savedFavorites[n])
            : Object.keys(savedFavorites);
    }

    function generateFavoritePreview(config) {
        if (!config) return '';
        const parts = [];

        if (config.fontName) parts.push(config.fontName);
        if (config.fontSizeScale != null) {
            parts.push(`${config.fontSizeScale}%`);
        } else if (config.fontSize) {
            parts.push(`${config.fontSize}px`);
        }
        if (config.fontOpticalSizing) parts.push(`optical ${config.fontOpticalSizing}`);
        if (config.fontWeight) {
            parts.push(`${config.fontWeight}wt`);
        }
        if (config.fontStyle === 'italic') {
            parts.push('italic');
        }
        if (config.fontColor) {
            parts.push(config.fontColor);
        }
        if (config.variableAxes && Object.keys(config.variableAxes).length > 0) {
            const axesCount = Object.keys(config.variableAxes).length;
            parts.push(`${axesCount} axes`);
        }

        return parts.join(' • ');
    }

    function generateDetailedFavoritePreview(config) {
        if (!config) return 'No configuration';

        const lines = [];
        if (config.fontName) lines.push(`Font: ${config.fontName}`);

        // Always show font size
        if (config.fontSizeScale != null) {
            lines.push(`Size: ${config.fontSizeScale}%`);
        } else if (config.basicControls?.fontSize) {
            lines.push(`Size: ${config.fontSize}px`);
        }
        if (hasInCollection(config && config.activeControls, 'line-height') &&
            config.lineHeight) {
            lines.push(`Line Height: ${config.lineHeight}`);
        }
        if (hasInCollection(config && config.activeControls, 'letter-spacing') &&
            config.letterSpacing != null) {
            lines.push(`Letter Spacing: ${config.letterSpacing}em`);
        }
        if (config.fontOpticalSizing) lines.push(`Optical sizing: ${config.fontOpticalSizing}`);
        if (hasInCollection(config && config.activeControls, 'weight') &&
            config.fontWeight && config.fontWeight !== 400) {
            lines.push(`Weight: ${config.fontWeight}`);
        }
        if (hasInCollection(config && config.activeControls, 'style') &&
            config.fontStyle === 'italic') {
            lines.push('Style: Italic');
        }

        // Only show active variable axes
        if (config.variableAxes) {
            const activeAxesEntries = Object.entries(config.variableAxes);

            if (activeAxesEntries.length > 0) {
                const axes = activeAxesEntries
                    .map(([axis, value]) => `${axis}:${value}`)
                    .join(', ');
                lines.push(`Axes: ${axes}`);
            }
        }

        return lines.join('\n');
    }

    function normalizeFavoriteSearch(str) {
        return String(str || '').trim().toLowerCase();
    }

    function favoriteMatchesSearch(name, config, query) {
        const q = normalizeFavoriteSearch(query);
        if (!q) return true;

        const searchable = [
            name,
            config && config.fontName,
            generateFavoritePreview(config),
            generateDetailedFavoritePreview(config).replace(/\n/g, ' ')
        ].join(' ').toLowerCase();

        return searchable.includes(q);
    }

    const FAVORITES_SROULETTE_POOLS = AFFOSroulette.POOL_LIST;

    function getSroulettePoolStorageKey(pool) {
        return AFFOSroulette.getPoolStorageKey(pool);
    }

    function getFavoriteSrouletteLabel(pool) {
        return AFFOSroulette.getPoolLabel(pool);
    }

    function getValidSroulettePoolInfoFromData(data, pool) {
        return AFFOSroulette.getValidPoolInfoFromData(data, pool);
    }

    function getAvailableSrouletteFavoriteEntriesFromData(data) {
        return FAVORITES_SROULETTE_POOLS.map(pool => {
            const info = getValidSroulettePoolInfoFromData(data, pool);
            if (!info.available) return null;
            return {
                kind: 'sroulette',
                pool,
                name: getFavoriteSrouletteLabel(pool),
                preview: `${info.count} Substack Roulette font${info.count === 1 ? '' : 's'}`
            };
        }).filter(Boolean);
    }

    function srouletteFavoriteMatchesSearch(entry, query) {
        const q = normalizeFavoriteSearch(query);
        if (!q) return true;
        return [entry && entry.name, entry && entry.preview, 'sroulette', 'substack roulette']
            .join(' ')
            .toLowerCase()
            .includes(q);
    }

    // ── Config Name & Preview (for Save Modal) ──────────────────────────────────

    function generateFontConfigName(position) {
        const config = popup.getCurrentUIConfig(position);
        if (!config) return 'Font Configuration';


        let name = config.fontName;
        const parts = [];

        // Only include font size in name if it's set (not null)
        if (config.fontSizeScale !== null && config.fontSizeScale !== undefined) {
            parts.push(`${config.fontSizeScale}%`);
        } else if (config.fontSize !== null && config.fontSize !== undefined) {
            parts.push(`${config.fontSize}px`);
        }
        if (config.fontOpticalSizing) parts.push(`optical ${config.fontOpticalSizing}`);
        if (config.fontWeight) {
            parts.push(`${config.fontWeight}wt`);
        }
        if (config.fontStyle === 'italic') {
            parts.push('italic');
        }
        if (config.lineHeight) {
            parts.push(`${config.lineHeight}lh`);
        }
        if (config.letterSpacing != null) {
            parts.push(`${config.letterSpacing}ls`);
        }
        if (config.fontColor) {
            parts.push('colored');
        }

        // Add variable axes that are active
        if (config.variableAxes && Object.keys(config.variableAxes).length > 0) {
            Object.entries(config.variableAxes).forEach(([axis, value]) => {
                // Abbreviate common axes
                let axisName = axis;
                switch(axis) {
                    case 'wght': axisName = 'wt'; break;
                    case 'wdth': axisName = 'wd'; break;
                    case 'slnt': axisName = 'sl'; break;
                    case 'opsz': axisName = 'opt'; break;
                }
                if (axisName) {
                    parts.push(`${axisName}${value}`);
                }
            });
        }

        // Combine parts with main name
        if (parts.length > 0) {
            name += ` (${parts.join(', ')})`;
        }

        // Truncate if too long
        if (name.length > 50) {
            name = name.substring(0, 47) + '...';
        }

        return name;
    }

    function generateConfigPreview(position) {
        const config = popup.getCurrentUIConfig(position);
        if (!config) return 'No configuration available';


        const lines = [];
        lines.push(`Font: ${config.fontName}`);

        // Only show font size if it's set (not null)
        if (config.fontSizeScale !== null && config.fontSizeScale !== undefined) {
            lines.push(`Size: ${config.fontSizeScale}%`);
        } else if (config.fontSize !== null && config.fontSize !== undefined) {
            lines.push(`Size: ${config.fontSize}px`);
        }
        if (config.lineHeight) {
            lines.push(`Line Height: ${config.lineHeight}`);
        }
        if (config.letterSpacing != null) {
            lines.push(`Letter Spacing: ${config.letterSpacing}em`);
        }
        if (config.fontOpticalSizing) lines.push(`Optical sizing: ${config.fontOpticalSizing}`);
        if (config.fontWeight && config.fontWeight !== 400) {
            lines.push(`Weight: ${config.fontWeight}`);
        }
        if (config.fontStyle === 'italic') {
            lines.push('Style: Italic');
        }
        if (config.fontColor) {
            lines.push(`Color: ${config.fontColor}`);
        }

        // Only show active variable axes
        if (config.variableAxes && Object.keys(config.variableAxes).length > 0) {
            const activeAxesEntries = Object.entries(config.variableAxes);

            if (activeAxesEntries.length > 0) {
                const axes = activeAxesEntries
                    .map(([axis, value]) => `${axis}: ${value}`)
                    .join(', ');
                lines.push(`Axes: ${axes}`);
            }
        }

        return lines.join('\n');
    }

    // ── Save Modal ──────────────────────────────────────────────────────────────

    function showSaveModal(position) {
        if (typeof popup.getCurrentPanelState === 'function' && popup.getCurrentPanelState(position).kind === 'sroulette') {
            return;
        }

        const modal = document.getElementById('save-modal');
        const nameInput = document.getElementById('save-modal-name');
        const configPreview = document.getElementById('save-modal-config');

        // Generate suggested name and preview
        const suggestedName = generateFontConfigName(position);
        const preview = generateConfigPreview(position);

        saveDraft = null;
        element('save-tags').textContent = 'Tags…';
        nameInput.value = suggestedName;
        configPreview.textContent = preview;

        // Store the position for when save is clicked
        modal.setAttribute('data-position', position);

        // Show modal
        modal.classList.add('visible');
    }

    function hideSaveModal() {
        const modal = document.getElementById('save-modal');
        modal.classList.remove('visible');
    }

    // ── Favorites Popup ─────────────────────────────────────────────────────────

    let srouletteFavoritesPopupEntries = [];

    function positionSupportsSrouletteFavorite(position) {
        return position === 'body' || position === 'serif' || position === 'sans' || position === 'mono';
    }

    function canOfferSrouletteFavoriteForPage(position) {
        return positionSupportsSrouletteFavorite(position);
    }

    async function loadSrouletteFavoritesForPopup(position) {
        if (!positionSupportsSrouletteFavorite(position)) return [];

        const origin = typeof popup.getActiveOrigin === 'function' ? await popup.getActiveOrigin() : null;
        if (!origin || !canOfferSrouletteFavoriteForPage(position)) return [];

        const data = await browser.storage.local.get([
            'affoSubstackRoulette',
            'affoSubstackRouletteSerif',
            'affoSubstackRouletteSans',
            'affoFavorites'
        ]);
        return getAvailableSrouletteFavoriteEntriesFromData(data);
    }

    async function showFavoritesPopup(position) {
        affoDebugLog('showFavoritesPopup called for position:', position);
        const popupElement = document.getElementById('favorites-popup');
        const listContainer = document.getElementById('favorites-popup-list');
        const noFavorites = document.getElementById('no-favorites');
        const searchInput = document.getElementById('favorites-search');
        affoDebugLog('Favorites popup elements:', {popup: popupElement, listContainer, noFavorites, searchInput});

        if (searchInput) {
            searchInput.value = '';
            searchInput.oninput = () => renderFavoritesPopupList(position, searchInput.value);
        }

        srouletteFavoritesPopupEntries = [];
        try {
            srouletteFavoritesPopupEntries = await loadSrouletteFavoritesForPopup(position);
        } catch (error) {
            affoDebugWarn('Could not load Sroulette favorites:', error);
            srouletteFavoritesPopupEntries = [];
        }

        await loadFavoritesFromStorage();
        loadFilter = '';
        popupElement.dataset.position = position;
        renderFilters(position);
        renderFavoritesPopupList(position, '');

        popupElement.classList.add('visible');
    }

    async function refreshLoadList(position) {
        srouletteFavoritesPopupEntries = await loadSrouletteFavoritesForPopup(position);
        renderFilters(position);
        renderFavoritesPopupList(position, element('favorites-search').value);
    }

    function renderFavoritesPopupList(position, query) {
        const listContainer = document.getElementById('favorites-popup-list');
        const noFavorites = document.getElementById('no-favorites');
        if (!listContainer || !noFavorites) return;

        // Check if there are any favorites
        const names = getOrderedFavoriteNames();
        const filteredSrouletteEntries = loadFilter ? [] : srouletteFavoritesPopupEntries.filter(entry => srouletteFavoriteMatchesSearch(entry, query));
        const candidates = loadFilter === QUICK ? [...tags.get(QUICK)] : names;
        const filteredNames = candidates.filter(name => {
            if (loadFilter === UNTAGGED && memberships(name).length) return false;
            if (tags.has(loadFilter) && !tags.get(loadFilter).has(name)) return false;
            return favoriteMatchesSearch(name, savedFavorites[name], query);
        });
        affoDebugLog('savedFavorites:', savedFavorites);
        affoDebugLog('savedFavoritesOrder:', savedFavoritesOrder);
        affoDebugLog('Favorite names to show:', filteredNames);

        listContainer.innerHTML = '';

        if (names.length === 0 && srouletteFavoritesPopupEntries.length === 0) {
            noFavorites.textContent = 'No saved favorites yet.';
            noFavorites.style.display = 'block';
            listContainer.style.display = 'none';
            return;
        }

        if (filteredNames.length === 0 && filteredSrouletteEntries.length === 0) {
            noFavorites.textContent = 'No favorites match your search.';
            noFavorites.style.display = 'block';
            listContainer.style.display = 'none';
        } else {
            noFavorites.style.display = 'none';
            listContainer.style.display = 'flex';

            filteredSrouletteEntries.forEach(entry => {
                const item = document.createElement('div');
                item.className = 'favorite-item sroulette-favorite-item';
                item.setAttribute('data-position', position);
                item.setAttribute('data-sroulette-pool', entry.pool);

                const info = document.createElement('div');
                info.className = 'favorite-item-info';

                const nameDiv = document.createElement('div');
                nameDiv.className = 'favorite-item-name';
                nameDiv.textContent = entry.name;

                const previewDiv = document.createElement('div');
                previewDiv.className = 'favorite-item-preview';
                previewDiv.textContent = entry.preview;

                info.appendChild(nameDiv);
                info.appendChild(previewDiv);
                item.appendChild(info);

                item.addEventListener('click', async function() {
                    const position = this.getAttribute('data-position');
                    const pool = this.getAttribute('data-sroulette-pool');
                    try {
                        if (typeof popup.markPanelAsSroulette === 'function') {
                            popup.markPanelAsSroulette(position, pool);
                        }
                        if (position === 'body') {
                            await popup.updateBodyButtons();
                        } else if (popup.currentViewMode === 'third-man-in') {
                            await popup.updateAllThirdManInButtons(position);
                        }
                    } catch (error) {
                        console.error('Error loading Sroulette favorite:', error);
                    } finally {
                        hideFavoritesPopup();
                    }
                });

                listContainer.appendChild(item);
            });

            // Populate favorites in saved order
            filteredNames.forEach(name => {
                const config = savedFavorites[name];
                const item = document.createElement('div');
                item.className = 'favorite-item';
                item.setAttribute('data-position', position);
                item.setAttribute('data-favorite-name', name);

                const info = document.createElement('div');
                info.className = 'favorite-item-info';

                const nameDiv = document.createElement('div');
                nameDiv.className = 'favorite-item-name';
                nameDiv.textContent = name;

                const previewDiv = document.createElement('div');
                previewDiv.className = 'favorite-item-preview';
                previewDiv.textContent = generateFavoritePreview(config);

                info.appendChild(nameDiv);
                info.appendChild(previewDiv);
                item.appendChild(info);

                bindTagHold(item, () => openTags(name, false, () => refreshLoadList(position)));

                // Click to load
                item.addEventListener('click', async function() {
                    const position = this.getAttribute('data-position');
                    const favoriteName = this.getAttribute('data-favorite-name');
                    const rawConfig = savedFavorites[favoriteName];
                    affoDebugLog('Loading favorite - raw config:', JSON.stringify(rawConfig, null, 2));
                    const config = normalizeConfig(rawConfig);
                    affoDebugLog('Loading favorite - processed config:', JSON.stringify(config, null, 2));

                    if (config) {
                        try {
                            // Apply font config and wait for completion
                            if (position === 'line' && typeof popup.selectLineFont === 'function') {
                                await popup.selectLineFont(config);
                            } else {
                                await popup.applyFontConfig(position, config);
                            }
                            affoDebugLog(`Favorite loaded and applied for ${position}`);

                            // Update Apply button visibility after loading favorite (now that control groups are updated)
                            if (position === 'body') {
                                await popup.updateBodyButtons();
                            } else if (popup.currentViewMode === 'third-man-in') {
                                await popup.updateAllThirdManInButtons();
                            } else if (popup.currentViewMode === 'faceoff') {
                                popup.saveExtensionState();
                            }

                            // Only hide popup after everything is complete
                            hideFavoritesPopup();
                        } catch (error) {
                            console.error('Error loading favorite:', error);
                            hideFavoritesPopup(); // Hide popup even on error
                        }
                    }
                });

                listContainer.appendChild(item);
            });
        }
    }

    function hideFavoritesPopup() {
        const popupElement = document.getElementById('favorites-popup');
        const searchInput = document.getElementById('favorites-search');
        if (searchInput) searchInput.value = '';
        srouletteFavoritesPopupEntries = [];
        popupElement.classList.remove('visible');
    }

    // ── Edit Favorites Modal ────────────────────────────────────────────────────

    async function showEditFavoritesModal() {
        await loadFavoritesFromStorage();
        editTag = '';
        membersOnly = false;
        renderTagControls();
        const modal = document.getElementById('edit-favorites-modal');
        const searchInput = document.getElementById('edit-favorites-search');

        if (searchInput) {
            searchInput.value = '';
            searchInput.oninput = () => renderEditFavoritesList(searchInput.value);
        }

        renderEditFavoritesList('');

        modal.classList.add('visible');
    }

    function renderEditFavoritesList(query) {
        const listContainer = document.getElementById('edit-favorites-list');
        const noFavorites = document.getElementById('no-edit-favorites');
        if (!listContainer || !noFavorites) return;

        // Clear existing content
        listContainer.innerHTML = '';
        listContainer.ondrop = listContainer.ondragover = null;

        // Check if there are any favorites
        const names = getOrderedFavoriteNames();
        const quickOrder = editTag === QUICK && membersOnly;
        const candidates = quickOrder ? [...tags.get(QUICK)] : names;
        const filteredNames = candidates.filter(name => (!membersOnly || tags.get(editTag).has(name))
            && favoriteMatchesSearch(name, savedFavorites[name], query));
        const isFiltering = normalizeFavoriteSearch(query).length > 0 || (editTag && !quickOrder);

        if (names.length === 0) {
            noFavorites.textContent = 'No saved favorites to edit.';
            noFavorites.style.display = 'block';
            listContainer.style.display = 'none';
        } else if (filteredNames.length === 0) {
            noFavorites.textContent = 'No favorites match your search.';
            noFavorites.style.display = 'block';
            listContainer.style.display = 'none';
        } else {
            noFavorites.style.display = 'none';
            listContainer.style.display = 'flex';

            // Populate editable favorites in saved order
            filteredNames.forEach(name => {
                const config = savedFavorites[name];
                const item = document.createElement('div');
                item.className = 'edit-favorite-item';
                item.setAttribute('data-name', name);

                // Drag handle
                const drag = document.createElement('div');
                drag.className = 'drag-handle';
                drag.setAttribute('title', isFiltering ? 'Clear search to reorder' : 'Drag to reorder');
                drag.textContent = '⋮⋮';
                // Only allow drag when dragging the handle
                drag.addEventListener('mousedown', function() {
                    if (!isFiltering) item.setAttribute('draggable', 'true');
                });
                drag.addEventListener('touchstart', function() {
                    if (!isFiltering) item.setAttribute('draggable', 'true');
                }, { passive: true });
                const disableDrag = () => item.removeAttribute('draggable');
                drag.addEventListener('mouseup', disableDrag);
                drag.addEventListener('touchend', disableDrag);
                if (isFiltering) {
                    drag.classList.add('drag-handle-disabled');
                }

                const info = document.createElement('div');
                info.className = 'edit-favorite-info';

                const nameDiv = document.createElement('div');
                nameDiv.className = 'edit-favorite-name';
                nameDiv.textContent = name;

                const previewDiv = document.createElement('div');
                previewDiv.className = 'edit-favorite-preview';
                previewDiv.textContent = generateDetailedFavoritePreview(config);

                if (!editTag || quickOrder) item.appendChild(drag);
                if (editTag) {
                    const check = document.createElement('input');
                    check.type = 'checkbox';
                    check.checked = tags.get(editTag).has(name);
                    check.setAttribute('aria-label', editTag + ' · ' + name);
                    check.onchange = () => {
                        const members = tags.get(editTag);
                        if (check.checked) members.add(name);
                        else members.delete(name);
                        storeTags([editTag]);
                        if (membersOnly) refreshEditor();
                        else renderTagControls();
                    };
                    item.append(check);
                    info.onclick = () => check.click();
                    previewDiv.textContent = generateFavoritePreview(config);
                }
                const edit = () => openTags(name, false, refreshEditor);
                bindTagHold(info, edit);
                info.appendChild(nameDiv);
                info.appendChild(previewDiv);

                const actions = document.createElement('div');
                actions.className = 'edit-favorite-actions';

                const deleteBtn = document.createElement('button');
                deleteBtn.className = 'delete-favorite-btn';
                deleteBtn.innerHTML = '🗑️';
                deleteBtn.title = `Delete ${name}`;
                deleteBtn.addEventListener('click', function() {
                    popup.showCustomConfirm(`Are you sure you want to delete "${name}"?`).then(confirmed => {
                        if (confirmed) {
                            delete savedFavorites[name];
                            if (Array.isArray(savedFavoritesOrder)) {
                                const i = savedFavoritesOrder.indexOf(name);
                                if (i !== -1) savedFavoritesOrder.splice(i, 1);
                            }
                            const changed = memberships(name);
                            changed.forEach(tag => tags.get(tag).delete(name));
                            saveFavoritesToStorage(changed);
                            renderTagControls();
                            const searchInput = document.getElementById('edit-favorites-search');
                            renderEditFavoritesList(searchInput ? searchInput.value : '');
                        }
                    });
                });

                if (!editTag) {
                    const chips = document.createElement('div');
                    chips.className = 'assigned-tags';
                    for (const tag of memberships(name)) {
                        const chip = tagButton(tag + ' ×', () => {
                            tags.get(tag).delete(name);
                            storeTags([tag]);
                            refreshEditor();
                        });
                        chip.setAttribute('aria-label', 'Remove ' + tag + ' from ' + name);
                        chips.append(chip);
                    }
                    info.append(chips);
                    const add = tagButton('Tags', edit);
                    add.setAttribute('aria-label', 'Edit tags for ' + name);
                    actions.append(add, deleteBtn);
                }

                item.appendChild(info);
                item.appendChild(actions);
                listContainer.appendChild(item);
            });
            // Enable drag-and-drop reordering
            if (!isFiltering) {
                enableFavoritesReorder(listContainer);
            }
        }
    }

    function hideEditFavoritesModal() {
        const modal = document.getElementById('edit-favorites-modal');
        const searchInput = document.getElementById('edit-favorites-search');
        if (searchInput) searchInput.value = '';
        modal.classList.remove('visible');
    }

    // ── Drag-and-Drop Reordering ────────────────────────────────────────────────

    function enableFavoritesReorder(container) {
        if (!container) return;

        // Get all drag handles for event listeners
        const dragHandles = container.querySelectorAll('.drag-handle');
        let dropIndicator = null;
        let autoScrollInterval = null;
        function ensureIndicator() {
            if (!dropIndicator) {
                dropIndicator = document.createElement('div');
                dropIndicator.className = 'drop-indicator';
            }
            if (!dropIndicator.parentNode) container.appendChild(dropIndicator);
            return dropIndicator;
        }
        function hideIndicator() {
            if (dropIndicator && dropIndicator.parentNode) dropIndicator.parentNode.removeChild(dropIndicator);
        }
        let currentMouseY = 0;
        function startAutoScroll(clientY) {
            currentMouseY = clientY;
            if (autoScrollInterval) return;

            // Find the actually scrollable container once
            let scrollContainer = container;
            if (container.scrollHeight <= container.clientHeight) {
                let parent = container.parentElement;
                while (parent && parent.scrollHeight <= parent.clientHeight && parent !== document.body) {
                    parent = parent.parentElement;
                }
                if (parent && parent.scrollHeight > parent.clientHeight) {
                    scrollContainer = parent;
                }
            }

            autoScrollInterval = setInterval(() => {
                // Use the scroll container's rect for zone calculations so scroll-up
                // triggers correctly even when the list extends above the visible area
                const scrollRect = scrollContainer.getBoundingClientRect();
                const scrollZone = 200;
                const maxScrollSpeed = 200;

                const shouldScrollUp = currentMouseY <= scrollRect.top + scrollZone;
                const shouldScrollDown = currentMouseY >= scrollRect.bottom - scrollZone;

                if (shouldScrollUp && scrollContainer.scrollTop > 0) {
                    let scrollSpeed;
                    if (currentMouseY < scrollRect.top) {
                        scrollSpeed = maxScrollSpeed;
                    } else {
                        const distanceFromTop = currentMouseY - scrollRect.top;
                        const normalizedDistance = Math.min(distanceFromTop / scrollZone, 1);
                        scrollSpeed = Math.max(30, maxScrollSpeed * (1 - normalizedDistance));
                    }
                    scrollContainer.scrollBy({ top: -scrollSpeed / 15, behavior: 'auto' });
                } else if (shouldScrollDown && scrollContainer.scrollTop < scrollContainer.scrollHeight - scrollContainer.clientHeight) {
                    let scrollSpeed;
                    if (currentMouseY > scrollRect.bottom) {
                        scrollSpeed = maxScrollSpeed;
                    } else {
                        const distanceFromBottom = scrollRect.bottom - currentMouseY;
                        const normalizedDistance = Math.min(distanceFromBottom / scrollZone, 1);
                        scrollSpeed = Math.max(30, maxScrollSpeed * (1 - normalizedDistance));
                    }
                    scrollContainer.scrollBy({ top: scrollSpeed / 15, behavior: 'auto' });
                }
            }, 16); // ~60fps for smooth scrolling
        }
        function updateAutoScroll(clientY) {
            currentMouseY = clientY;
        }
        function stopAutoScroll() {
            if (autoScrollInterval) {
                clearInterval(autoScrollInterval);
                autoScrollInterval = null;
            }
        }
        // Get favorite items for HTML5 drag events
        const favoriteItems = container.querySelectorAll('.edit-favorite-item');
        favoriteItems.forEach(item => {
            // Desktop HTML5 DnD
            item.addEventListener('dragstart', (_e) => {
                item.classList.add('dragging');
                ensureIndicator();
            });
            item.addEventListener('dragend', () => {
                item.classList.remove('dragging');
                item.removeAttribute('draggable');
                persistFavoritesOrder(container);
                hideIndicator();
                stopAutoScroll();
            });
        });
        container.ondragover = (e) => {
            e.preventDefault();
            const after = getDragAfterElement(container, e.clientY);
            const dragging = container.querySelector('.dragging');
            if (!dragging) return;

            // Update auto-scroll position and start if needed
            if (!autoScrollInterval) {
                startAutoScroll(e.clientY);
            } else {
                updateAutoScroll(e.clientY);
            }

            // Store the target position for when drop happens, but don't move the item yet
            dragging.dataset.dropAfter = after ? after.dataset.name : '';

            // Only position drop indicator - don't actually move the item during drag
            const ind = ensureIndicator();
            const crect = container.getBoundingClientRect();
            let topPx;
            if (after == null) {
                // Drop at end
                const items = [...container.querySelectorAll('.edit-favorite-item:not(.dragging)')];
                const last = items[items.length - 1];
                const lrect = last ? last.getBoundingClientRect() : null;
                topPx = (lrect ? (lrect.bottom - crect.top + container.scrollTop) : (container.scrollTop + container.scrollHeight));
            } else {
                // Drop before this item
                const arect = after.getBoundingClientRect();
                topPx = (arect.top - crect.top + container.scrollTop);
            }
            ind.style.top = `${Math.max(0, topPx)}px`;
        };

        container.ondrop = (e) => {
            e.preventDefault();
            const dragging = container.querySelector('.dragging');
            if (!dragging) return;

            // Now actually perform the reorder based on stored drop position
            const dropAfterName = dragging.dataset.dropAfter;
            if (dropAfterName === '') {
                // Drop at end
                container.appendChild(dragging);
            } else {
                // Drop before the specified item
                const after = childNamed(container, dropAfterName);
                if (after) {
                    container.insertBefore(dragging, after);
                }
            }

            // Clean up
            delete dragging.dataset.dropAfter;
        };

        // Pointer/touch fallback (works on mobile)
        let ptr = { active: false, item: null, container: null };
        let proxy = null;
        let startOffsetY = 0;
        const onPointerMove = (e) => {
            if (!ptr.active || !ptr.container || !ptr.item) return;
            const after = getDragAfterElement(ptr.container, e.clientY);
            const dragging = ptr.item;

            // Update proxy position
            if (proxy) {
                const y = e.clientY - startOffsetY;
                proxy.style.top = `${y}px`;
            }

            // Update auto-scroll position and start if needed
            if (!autoScrollInterval) {
                startAutoScroll(e.clientY);
            } else {
                updateAutoScroll(e.clientY);
            }

            // Store the target position for when drop happens, but don't move the item yet
            dragging.dataset.dropAfter = after ? after.dataset.name : '';

            // Only show indicator - don't actually move the item during drag
            const ind = ensureIndicator();
            const crect = ptr.container.getBoundingClientRect();
            let topPx;
            if (after == null) {
                // Drop at end
                const items = [...ptr.container.querySelectorAll('.edit-favorite-item:not(.dragging)')];
                const last = items[items.length - 1];
                const lrect = last ? last.getBoundingClientRect() : null;
                topPx = (lrect ? (lrect.bottom - crect.top + ptr.container.scrollTop) : (ptr.container.scrollTop + ptr.container.scrollHeight));
            } else {
                // Drop before this item
                const arect = after.getBoundingClientRect();
                topPx = (arect.top - crect.top + ptr.container.scrollTop);
            }
            ind.style.top = `${Math.max(0, topPx)}px`;
        };
        const onPointerUp = (e) => {
            if (!ptr.active) return;
            try { e.target.releasePointerCapture && e.target.releasePointerCapture(e.pointerId); } catch (_) {}

            // Perform the actual reorder based on stored drop position
            const dragging = ptr.item;
            const dropAfterName = dragging.dataset.dropAfter;
            if (dropAfterName !== undefined) {
                if (dropAfterName === '') {
                    // Drop at end
                    ptr.container.appendChild(dragging);
                } else {
                    // Drop before the specified item
                    const after = childNamed(ptr.container, dropAfterName);
                    if (after) {
                        ptr.container.insertBefore(dragging, after);
                    }
                }
            }

            // Clean up
            delete dragging.dataset.dropAfter;
            ptr.item.classList.remove('dragging');
            ptr.item.removeAttribute('draggable');
            persistFavoritesOrder(ptr.container);
            if (proxy && proxy.parentNode) proxy.parentNode.removeChild(proxy);
            proxy = null;
            hideIndicator();
            stopAutoScroll();
            ptr = { active: false, item: null, container: null };
            document.removeEventListener('pointermove', onPointerMove);
            document.removeEventListener('pointerup', onPointerUp);
            document.removeEventListener('pointercancel', onPointerUp);
        };
        dragHandles.forEach(handle => {
            handle.addEventListener('pointerdown', (e) => {
                const item = e.target.closest('.edit-favorite-item');
                if (!item) return;

                // Prevent default browser behavior (text selection, page scroll, etc.)
                e.preventDefault();

                ptr = { active: true, item, container };
                item.classList.add('dragging');
                // Prevent page scroll while dragging
                try { e.target.setPointerCapture && e.target.setPointerCapture(e.pointerId); } catch (_) {}

                // Create floating proxy of the item for clearer drag feedback
                const rect = item.getBoundingClientRect();
                startOffsetY = e.clientY - rect.top;
                proxy = item.cloneNode(true);
                proxy.classList.add('dragging-proxy');
                proxy.style.width = `${rect.width}px`;
                proxy.style.left = `${rect.left}px`;
                proxy.style.top = `${rect.top}px`;
                document.body.appendChild(proxy);
                ensureIndicator();
                // Attach global listeners
                document.addEventListener('pointermove', onPointerMove, { passive: false });
                document.addEventListener('pointerup', onPointerUp);
                document.addEventListener('pointercancel', onPointerUp);
            }, { passive: false });
        });
    }

    function childNamed(container, name) {
        return [...container.children].find(row => row.dataset.name === name);
    }

    function getDragAfterElement(container, y) {
        const els = [...container.querySelectorAll('.edit-favorite-item:not(.dragging)')];
        let closest = { offset: Number.NEGATIVE_INFINITY, element: null };
        els.forEach(child => {
            const box = child.getBoundingClientRect();
            const offset = y - box.top - box.height / 2;
            if (offset < 0 && offset > closest.offset) {
                closest = { offset, element: child };
            }
        });
        return closest.element;
    }

    function persistFavoritesOrder(container) {
        const names = Array.from(container.querySelectorAll('.edit-favorite-item'))
            .map(el => el.getAttribute('data-name'))
            .filter(Boolean);
        if (editTag === QUICK && membersOnly) {
            tags.set(QUICK, new Set(names));
            storeTags();
            return;
        }
        savedFavoritesOrder = names;
        saveFavoritesToStorage();
    }

    function setupEventListeners() {
        setupTags();
        browser.storage.onChanged.addListener(async (changes, area) => {
            if (area !== 'local') return;
            const libraryChanged = changes.affoFavorites || changes.affoFavoritesOrder;
            if (!libraryChanged && !changes.affoFavoriteTags && ![...POOLS.values()].some(key => changes[key])) return;
            // The popup already applied its own edits. Avoid rebuilding a long list
            // under a finger while checking several rows in succession.
            const current = { ...tagValues(POOLS.keys()), affoFavorites: savedFavorites, affoFavoritesOrder: savedFavoritesOrder };
            if (!Object.keys(current).some(key => changes[key] &&
                JSON.stringify(changes[key].newValue) !== JSON.stringify(current[key]))) return;

            favoritesReady = null;
            await loadFavoritesFromStorage();
            if (element('edit-favorites-modal').classList.contains('visible')) refreshEditor();
            const load = element('favorites-popup');
            if (load.classList.contains('visible')) await refreshLoadList(load.dataset.position);
        });
        // Initialize favorites system
        loadFavoritesFromStorage();

        // Save favorite functionality
        function setupSaveFavorite(position) {
            const ids = [
                `${position}-save-favorite`,
                `${position}-save-favorite-bar`
            ];
            ids.forEach(id => {
                const btn = document.getElementById(id);
                if (btn && !btn.__affoBound) {
                    btn.addEventListener('click', function() { showSaveModal(position); });
                    btn.__affoBound = true;
                }
            });
        }

        // Load favorite functionality - now opens popup
        function setupLoadFavorite(position) {
            const ids = [
                `${position}-load-favorite`,
                `${position}-load-favorite-bar`
            ];
            ids.forEach(id => {
                const btn = document.getElementById(id);
                if (btn && !btn.__affoBound) {
                    btn.addEventListener('click', function() { showFavoritesPopup(position); });
                    btn.__affoBound = true;
                }
            });
        }

        // Setup save modal event handlers
        const saveModal = document.getElementById('save-modal');
        const saveModalClose = document.getElementById('save-modal-close');
        const saveModalCancel = document.getElementById('save-modal-cancel');
        const saveModalSave = document.getElementById('save-modal-save');
        const saveModalName = document.getElementById('save-modal-name');

        // Close modal handlers
        saveModalClose.addEventListener('click', hideSaveModal);
        saveModalCancel.addEventListener('click', hideSaveModal);

        // Close on background click
        saveModal.addEventListener('click', function(e) {
            if (e.target === saveModal) {
                hideSaveModal();
            }
        });

        // Save button handler
        saveModalSave.addEventListener('click', function() {
            const name = saveModalName.value.trim();
            const position = saveModal.getAttribute('data-position');

            if (typeof popup.getCurrentPanelState === 'function' && popup.getCurrentPanelState(position).kind === 'sroulette') {
                hideSaveModal();
                return;
            }

            if (!name) {
                popup.showCustomAlert('Please enter a name for this favorite');
                return;
            }

            const config = popup.getCurrentUIConfig(position);
            affoDebugLog('Saving favorite - config from getCurrentUIConfig:', JSON.stringify(config, null, 2));
            savedFavorites[name] = config;
            if (!Array.isArray(savedFavoritesOrder)) savedFavoritesOrder = [];
            if (savedFavoritesOrder.indexOf(name) === -1) savedFavoritesOrder.push(name);
            const changed = saveDraft ? applyTags(name, saveDraft) : [];
            saveFavoritesToStorage(changed);

            hideSaveModal();
            popup.showCustomAlert(`Saved "${name}" to favorites!`);
        });

        // Save on Enter key in name input
        saveModalName.addEventListener('keydown', function(e) {
            if (e.key === 'Enter') {
                saveModalSave.click();
            }
        });

        // Setup new favorites popup and edit modal event handlers
        const favoritesPopup = document.getElementById('favorites-popup');
        const favoritesPopupClose = document.getElementById('favorites-popup-close');
        const editFavoritesModal = document.getElementById('edit-favorites-modal');
        const editModalClose = document.getElementById('edit-modal-close');
        const editFavoritesBtn = document.getElementById('edit-favorites');

        // Favorites popup handlers
        if (favoritesPopupClose) {
            favoritesPopupClose.addEventListener('click', hideFavoritesPopup);
        }
        if (favoritesPopup) {
            favoritesPopup.addEventListener('click', function(e) {
                if (e.target === favoritesPopup) {
                    hideFavoritesPopup();
                }
            });
        }

        // Edit favorites modal handlers
        if (editModalClose) {
            editModalClose.addEventListener('click', hideEditFavoritesModal);
        }
        if (editFavoritesModal) {
            editFavoritesModal.addEventListener('click', function(e) {
                if (e.target === editFavoritesModal) {
                    hideEditFavoritesModal();
                }
            });
        }

        // Edit favorites buttons for all modes
        if (editFavoritesBtn) {
            editFavoritesBtn.addEventListener('click', showEditFavoritesModal);
        }

        const editFavoritesBodyBtn = document.getElementById('edit-favorites-body');
        if (editFavoritesBodyBtn) {
            editFavoritesBodyBtn.addEventListener('click', showEditFavoritesModal);
        }

        document.getElementById('edit-favorites-line')?.addEventListener('click', showEditFavoritesModal);

        const editFavoritesTmiBtn = document.getElementById('edit-favorites-tmi');
        if (editFavoritesTmiBtn) {
            editFavoritesTmiBtn.addEventListener('click', showEditFavoritesModal);
        }

        // Close popups/modals on Escape key
        document.addEventListener('keydown', function(e) {
            if (e.key === 'Escape' && !element('favorite-tag-sheet').open && !element('tag-name-dialog').open) {
                if (saveModal.classList.contains('visible')) {
                    hideSaveModal();
                }
                if (favoritesPopup.classList.contains('visible')) {
                    hideFavoritesPopup();
                }
                if (editFavoritesModal.classList.contains('visible')) {
                    hideEditFavoritesModal();
                }
            }
        });

        for (const position of ['top', 'bottom', 'body', 'serif', 'sans', 'mono', 'line']) {
            setupSaveFavorite(position);
            setupLoadFavorite(position);
        }
    }


    return {
        loadFavoritesFromStorage,
        getPoolData,
        saveFavoritesToStorage,
        hasInCollection,
        getOrderedFavoriteNames,
        generateFavoritePreview,
        generateDetailedFavoritePreview,
        generateFontConfigName,
        generateConfigPreview,
        showSaveModal,
        hideSaveModal,
        showFavoritesPopup,
        hideFavoritesPopup,
        showEditFavoritesModal,
        hideEditFavoritesModal,
        setupEventListeners,
        normalizeFavoriteSearch,
        favoriteMatchesSearch,
        getValidSroulettePoolInfoFromData,
        getAvailableSrouletteFavoriteEntriesFromData,
        srouletteFavoriteMatchesSearch,
        positionSupportsSrouletteFavorite,
        canOfferSrouletteFavoriteForPage,
        getSavedFavorites
    };
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = { create, readTags, validTag, ...create({}) };
} else {
    root.AFFOFavorites = { create };
}
})(globalThis);
