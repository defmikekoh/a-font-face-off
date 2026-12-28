const test = require('node:test');
const assert = require('node:assert/strict');

globalThis.AFFOSroulette = require('../src/sroulette-utils.js');

const {
    favoriteMatchesSearch,
    getAvailableSrouletteFavoriteEntriesFromData,
    getValidSroulettePoolInfoFromData,
    normalizeFavoriteSearch,
    canOfferSrouletteFavoriteForPage,
    positionSupportsSrouletteFavorite,
    create,
    srouletteFavoriteMatchesSearch,
} = require('../src/favorites.js');

test('normalizeFavoriteSearch trims and lowercases queries', () => {
    assert.equal(normalizeFavoriteSearch('  Roboto  '), 'roboto');
    assert.equal(normalizeFavoriteSearch(null), '');
});

test('favoriteMatchesSearch matches favorite name, font name, and preview text', () => {
    const config = {
        fontName: 'Roboto Flex',
        fontSize: 18,
        fontWeight: 650,
        fontStyle: 'italic',
    };

    assert.equal(favoriteMatchesSearch('Article Body', config, 'article'), true);
    assert.equal(favoriteMatchesSearch('Article Body', config, 'roboto'), true);
    assert.equal(favoriteMatchesSearch('Article Body', config, '650wt'), true);
    assert.equal(favoriteMatchesSearch('Article Body', config, 'mono'), false);
});

test('getAvailableSrouletteFavoriteEntriesFromData returns configured Sroulette pseudo-favorites', () => {
    const data = {
        affoSubstackRoulette: true,
        affoSubstackRouletteSerif: ['Serif One', 'Missing Serif'],
        affoSubstackRouletteSans: ['Sans One'],
        affoFavorites: {
            'Serif One': { fontName: 'Lora' },
            'Sans One': { fontName: 'Inter' },
        }
    };

    assert.deepEqual(getValidSroulettePoolInfoFromData(data, 'serif'), {
        available: true,
        count: 1,
    });

    assert.deepEqual(getAvailableSrouletteFavoriteEntriesFromData(data), [
        {
            kind: 'sroulette',
            pool: 'serif',
            name: 'Sroulette Serif',
            preview: '1 Substack Roulette font',
        },
        {
            kind: 'sroulette',
            pool: 'sans',
            name: 'Sroulette Sans',
            preview: '1 Substack Roulette font',
        },
    ]);
});

test('getAvailableSrouletteFavoriteEntriesFromData hides disabled or empty pools', () => {
    assert.deepEqual(getAvailableSrouletteFavoriteEntriesFromData({
        affoSubstackRoulette: false,
        affoSubstackRouletteSerif: ['Serif One'],
        affoFavorites: { 'Serif One': { fontName: 'Lora' } }
    }), []);

    assert.deepEqual(getAvailableSrouletteFavoriteEntriesFromData({
        affoSubstackRouletteSerif: ['Missing Serif'],
        affoSubstackRouletteSans: [],
        affoFavorites: {}
    }), []);
});

test('srouletteFavoriteMatchesSearch matches labels and roulette terms', () => {
    const entry = {
        kind: 'sroulette',
        pool: 'serif',
        name: 'Sroulette Serif',
        preview: '2 Substack Roulette fonts',
    };

    assert.equal(srouletteFavoriteMatchesSearch(entry, 'sroulette'), true);
    assert.equal(srouletteFavoriteMatchesSearch(entry, 'substack'), true);
    assert.equal(srouletteFavoriteMatchesSearch(entry, 'sans'), false);
});

test('Sroulette pseudo-favorites are selectable for the mono TMI panel', () => {
    assert.equal(positionSupportsSrouletteFavorite('body'), true);
    assert.equal(positionSupportsSrouletteFavorite('mono'), true);
    assert.equal(positionSupportsSrouletteFavorite('top'), false);
    assert.equal(canOfferSrouletteFavoriteForPage('mono', true), true);
    assert.equal(canOfferSrouletteFavoriteForPage('serif', true), true);
    assert.equal(canOfferSrouletteFavoriteForPage('serif', false), true);
});

test('showSaveModal is blocked while Sroulette is selected', () => {
    const previousDocument = global.document;
    let documentTouched = false;

    const { showSaveModal } = create({ getCurrentPanelState: () => ({ kind: 'sroulette', pool: 'serif' }) });
    global.document = {
        getElementById() {
            documentTouched = true;
            throw new Error('Sroulette save guard should return before modal DOM access');
        }
    };

    try {
        showSaveModal('serif');
        assert.equal(documentTouched, false);
    } finally {
        if (previousDocument === undefined) delete global.document;
        else global.document = previousDocument;
    }
});

test('favorites instances own their loaded data and order independently', async () => {
    const previousBrowser = global.browser;
    let stored = {
        affoFavorites: { First: { fontName: 'Lora', variableAxes: {} } },
        affoFavoritesOrder: ['First']
    };
    global.browser = { storage: { local: { get: async () => globalThis.structuredClone(stored) } } };
    try {
        const first = create({});
        const second = create({});
        await first.loadFavoritesFromStorage();
        stored = {
            affoFavorites: { Second: { fontName: 'Inter', variableAxes: {} } },
            affoFavoritesOrder: ['Second']
        };
        await second.loadFavoritesFromStorage();
        assert.deepEqual(first.getOrderedFavoriteNames(), ['First']);
        assert.deepEqual(second.getOrderedFavoriteNames(), ['Second']);
        assert.equal(first.getSavedFavorites().First.fontName, 'Lora');
        assert.equal(second.getSavedFavorites().Second.fontName, 'Inter');
    } finally {
        if (previousBrowser === undefined) delete global.browser;
        else global.browser = previousBrowser;
    }
});

test('explicit default axes appear in the favorite name and both previews', () => {
    const config = { fontName: 'Test', fontWeight: 700, variableAxes: { wght: 400, slnt: 0 } };
    const favorites = create({ getCurrentUIConfig: () => config });
    assert.match(favorites.generateFontConfigName('body'), /700wt, wt400, sl0/);
    assert.match(favorites.generateConfigPreview('body'), /wght: 400, slnt: 0/);
    assert.match(favorites.generateDetailedFavoritePreview(config), /wght:400, slnt:0/);
});

test('popup setup, picker and pool queries share a single favorites read', async () => {
    const previousBrowser = global.browser;
    let reads = 0;
    global.browser = { storage: { local: { get: async keys => {
        if (!keys.includes('affoFavorites')) return {};
        reads++;
        return { affoFavorites: { A: { fontName: 'Inter' } }, affoFavoritesOrder: ['A'] };
    } } } };
    try {
        const favorites = create({});
        await Promise.all([favorites.loadFavoritesFromStorage(), favorites.getPoolData()]);
        const data = await favorites.getPoolData();
        assert.equal(data.affoFavorites.A.fontName, 'Inter');
        assert.equal(reads, 1);
    } finally {
        if (previousBrowser === undefined) delete global.browser;
        else global.browser = previousBrowser;
    }
});

test('tag membership preserves existing pools and seeds only legacy Quick Picks', () => {
    const { readTags } = require('../src/favorites.js');
    const order = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
    const data = { affoSubstackRouletteSerif: ['A', 'F', 'Missing'], affoSubstackRouletteSans: ['A'] };
    const legacy = readTags(data, order);
    assert.deepEqual([...legacy.get('Quick Pick')], order.slice(0, 5));
    assert.deepEqual([...legacy.get('Sroulette Serif')], ['A', 'F']);
    assert.deepEqual([...legacy.get('Sroulette Sans')], ['A']);
    data.affoFavoriteTags = { quickPick: [], custom: { Reading: ['F', 'F', 'Missing'], Empty: [] } };
    const tags = readTags(data, order);
    assert.deepEqual([...tags.get('Quick Pick')], []);
    assert.deepEqual([...tags.get('Reading')], ['F']);
    assert.equal(tags.get('Empty').size, 0);
    data.affoFavoriteTags.quickPick = [...order].reverse();
    assert.deepEqual([...readTags(data, order).get('Quick Pick')], [...order].reverse());
});

test('custom tags reserve built-ins and filters and accept case-only renames', () => {
    const { validTag } = require('../src/favorites.js');
    const tags = new Set(['Reading']);
    for (const name of ['', 'QUICK PICK', 'sroulette sans', 'Sroulette Serif', 'all', 'Untagged', 'reading']) {
        assert.equal(validTag(name, tags), false);
    }
    assert.equal(validTag('READING', tags, 'Reading'), true);
    assert.equal(validTag('E-ink', tags), true);
});
