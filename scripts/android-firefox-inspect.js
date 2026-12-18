#!/usr/bin/env node

const { Builder, By, until } = require('selenium-webdriver');
const firefox = require('selenium-webdriver/firefox');
const { checkPageInfo } = require('./firefox-page-info');
const { restoreNormalProfile } = require('./android-firefox-normal-profile');
const childProcess = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const assert = require('node:assert/strict');
const path = require('node:path');
const {
    loadBookmarkList,
    parseUiNodes,
} = require('./android-firefox-bookmarks');
const { loadTargets, resolveTarget, isApprovedFirefoxReset } = require('./android-test-targets');

const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_URL = 'https://en.wikipedia.org/wiki/Typography';
const DEFAULT_XPI = path.join(ROOT_DIR, 'web-ext-artifacts', 'latest.xpi');
const DEFAULT_BOOKMARK_FILE = path.join(
    ROOT_DIR,
    '.agents',
    'skills',
    'desktop-testing',
    'references',
    'android-firefox-bookmarks.json',
);
const ADB_COMMAND_TIMEOUT_MS = 10000;
const DEFAULT_SEED_SERIF = 'Charis';
const DEFAULT_SEED_SANS = 'Andika';
const DEFAULT_SELECTORS = [
    'body',
    'h1',
    'p:not(.mw-empty-elt)',
    'li',
    'a[href]',
    '[data-affo-font-type]',
    '#affo-left-toolbar-iframe',
];

function printUsage() {
    console.log(`Usage: node scripts/android-firefox-inspect.js [options]

Inspect real DOM and computed CSS in Firefox for Android via geckodriver.

Options:
  --url <url>              URL to inspect (default: ${DEFAULT_URL})
  --serial <id>            ADB device serial (default: configured emulator or single device)
  --target <alias>         Resolve a device alias from ztemp/android-targets.json
  --package <name>         Android Firefox package to launch (required)
  --activity <name>        Android activity to launch (default: geckodriver default)
  --allow-clear-package-data
                            Acknowledge that Android geckodriver clears the selected
                            Firefox package data when creating a session
  --allow-unapproved-target Allow an explicitly authorized target outside AGENTS.md standing approval
  --wait-complete          Wait for document.readyState to reach complete (default accepts interactive)
  --preflight-only         Check device/package/wake/forward/socket state, then exit
                            without starting geckodriver or clearing Firefox data
  --xpi <path>             Extension XPI to install (default: web-ext-artifacts/latest.xpi)
  --skip-addon             Do not install an extension before navigating
  --allow-addon-failure    Continue inspection if addon installation fails
  --bookmarks <path>       JSON bookmark list restored after reset
                            (default: .agents/skills/desktop-testing/references/android-firefox-bookmarks.json)
  --skip-bookmarks         Do not restore the configured bookmarks after reset
  --test-line-change       Exercise the native Line Change popup on a local font fixture
  --expect-affo            Require a content-script reply with the inspected page URL
  --restore-normal-profile-only
                            Restore normal-profile favorites without clearing package data
  --skip-normal-profile-seed
                            Skip normal Fenix Charis/Andika restoration after reset
  --seed-substack-roulette Seed extension storage with deterministic Substack Roulette config (opt-in, temporary profile only)
  --skip-substack-roulette-seed
                            Leave extension storage at its post-reset defaults
  --seed-serif <name>      Serif favorite to seed for Substack Roulette (default: ${DEFAULT_SEED_SERIF})
  --seed-sans <name>       Sans favorite to seed for Substack Roulette (default: ${DEFAULT_SEED_SANS})
  --selector <css>         Selector to inspect; may be repeated
  --out <path>             Write JSON to a file instead of stdout
  --timeout <ms>           Page/script timeout in milliseconds (default: 30000)
  --settle <ms>            Wait after document readiness before inspecting (default: 1000)
  --geckodriver <path>     geckodriver binary path (default: PATH)
  --geckodriver-log <path> Trace log path (default: timestamped file under ztemp/)
  --verbose-geckodriver    Compatibility flag; trace logging is always enabled
  --help                   Show this help

Examples:
  npm run build:latest
  npm run inspect:android-firefox -- --target my-device --package org.mozilla.fenix --allow-clear-package-data --url https://example.com --expect-affo
  npm run inspect:android-firefox -- --serial DEVICE_ID --package TEST_ONLY_FIREFOX_PACKAGE --allow-clear-package-data --url https://scottsumner.substack.com/p/the-odd-disappearance-of-the-business --expect-affo --settle 15000 --selector html --selector p
`);
}

function parseArgs(argv) {
    const args = {
        url: process.env.AFFO_ANDROID_URL || DEFAULT_URL,
        serial: process.env.AFFO_ANDROID_SERIAL || '',
        targetAlias: '',
        packageName: process.env.AFFO_ANDROID_PACKAGE || '',
        activityName: process.env.AFFO_ANDROID_ACTIVITY || '',
        allowClearPackageData: process.env.AFFO_ANDROID_ALLOW_CLEAR_PACKAGE_DATA === '1',
        allowUnapprovedTarget: process.env.AFFO_ANDROID_ALLOW_UNAPPROVED_TARGET === '1',
        preflightOnly: process.env.AFFO_ANDROID_PREFLIGHT_ONLY === '1',
        xpiPath: process.env.AFFO_ANDROID_XPI || DEFAULT_XPI,
        skipAddon: process.env.AFFO_ANDROID_SKIP_ADDON === '1',
        allowAddonFailure: process.env.AFFO_ANDROID_ALLOW_ADDON_FAILURE === '1',
        bookmarkFile: process.env.AFFO_ANDROID_BOOKMARKS
            ? path.resolve(process.env.AFFO_ANDROID_BOOKMARKS)
            : DEFAULT_BOOKMARK_FILE,
        seedBookmarks: process.env.AFFO_ANDROID_SKIP_BOOKMARKS !== '1',
        expectAffo: process.env.AFFO_ANDROID_EXPECT_AFFO === '1',
        seedSubstackRoulette: false,
        seedNormalProfile: true,
        restoreNormalProfileOnly: false,
        seedSerif: process.env.AFFO_ANDROID_SEED_SERIF || DEFAULT_SEED_SERIF,
        seedSans: process.env.AFFO_ANDROID_SEED_SANS || DEFAULT_SEED_SANS,
        selectors: [],
        outPath: process.env.AFFO_ANDROID_OUT || '',
        timeoutMs: Number(process.env.AFFO_ANDROID_TIMEOUT || 30000),
        settleMs: Number(process.env.AFFO_ANDROID_SETTLE || 1000),
        geckodriverPath: process.env.GECKODRIVER_PATH || '',
        geckodriverLogPath: process.env.AFFO_ANDROID_GECKODRIVER_LOG || '',
        verboseGeckodriver: process.env.AFFO_ANDROID_GECKODRIVER_VERBOSE === '1',
    };

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--help' || arg === '-h') {
            args.help = true;
        } else if (arg === '--url') {
            args.url = requireValue(argv, ++i, arg);
        } else if (arg === '--serial') {
            args.serial = requireValue(argv, ++i, arg);
        } else if (arg === '--target') {
            args.targetAlias = requireValue(argv, ++i, arg);
        } else if (arg === '--package') {
            args.packageName = requireValue(argv, ++i, arg);
        } else if (arg === '--activity') {
            args.activityName = requireValue(argv, ++i, arg);
        } else if (arg === '--allow-clear-package-data') {
            args.allowClearPackageData = true;
        } else if (arg === '--allow-unapproved-target') {
            args.allowUnapprovedTarget = true;
        } else if (arg === '--wait-complete') {
            args.waitComplete = true;
        } else if (arg === '--preflight-only') {
            args.preflightOnly = true;
        } else if (arg === '--xpi') {
            args.xpiPath = path.resolve(requireValue(argv, ++i, arg));
        } else if (arg === '--skip-addon') {
            args.skipAddon = true;
        } else if (arg === '--allow-addon-failure') {
            args.allowAddonFailure = true;
        } else if (arg === '--bookmarks') {
            args.bookmarkFile = path.resolve(requireValue(argv, ++i, arg));
        } else if (arg === '--skip-bookmarks') {
            args.seedBookmarks = false;
        } else if (arg === '--test-line-change') {
            args.testLineChange = true;
        } else if (arg === '--expect-affo') {
            args.expectAffo = true;
        } else if (arg === '--restore-normal-profile-only') {
            args.restoreNormalProfileOnly = true;
        } else if (arg === '--skip-normal-profile-seed') {
            args.seedNormalProfile = false;
        } else if (arg === '--seed-substack-roulette') {
            args.seedSubstackRoulette = true;
        } else if (arg === '--skip-substack-roulette-seed') {
            args.seedSubstackRoulette = false;
        } else if (arg === '--seed-serif') {
            args.seedSerif = requireValue(argv, ++i, arg);
        } else if (arg === '--seed-sans') {
            args.seedSans = requireValue(argv, ++i, arg);
        } else if (arg === '--selector') {
            args.selectors.push(requireValue(argv, ++i, arg));
        } else if (arg === '--out') {
            args.outPath = path.resolve(requireValue(argv, ++i, arg));
        } else if (arg === '--timeout') {
            args.timeoutMs = Number(requireValue(argv, ++i, arg));
        } else if (arg === '--settle') {
            args.settleMs = Number(requireValue(argv, ++i, arg));
        } else if (arg === '--geckodriver') {
            args.geckodriverPath = path.resolve(requireValue(argv, ++i, arg));
        } else if (arg === '--geckodriver-log') {
            args.geckodriverLogPath = path.resolve(requireValue(argv, ++i, arg));
        } else if (arg === '--verbose-geckodriver') {
            args.verboseGeckodriver = true;
        } else {
            throw new Error(`Unknown option: ${arg}`);
        }
    }

    if (args.help) return args;
    if (args.testLineChange && !argv.includes('--url') && !process.env.AFFO_ANDROID_URL) {
        args.url = null;
    }

    if (!Number.isFinite(args.timeoutMs) || args.timeoutMs <= 0) {
        throw new Error('--timeout must be a positive number');
    }
    if (!Number.isFinite(args.settleMs) || args.settleMs < 0) {
        throw new Error('--settle must be zero or a positive number');
    }
    if (!args.packageName.trim()) {
        throw new Error('--package is required. Use a dedicated Firefox Android installation/profile reserved for automation.');
    }
    if (!args.preflightOnly && !args.restoreNormalProfileOnly && !args.allowClearPackageData) {
        throw new Error([
            'Refusing to launch Firefox Android without --allow-clear-package-data.',
            'Android geckodriver clears the selected app package data during session creation.',
            'Use only an approved disposable/testing Firefox installation; tabs, settings, add-ons, bookmarks, and other app data will be erased.'
        ].join(' '));
    }
    if (!args.seedSerif.trim()) {
        throw new Error('--seed-serif must not be empty');
    }
    if (!args.seedSans.trim()) {
        throw new Error('--seed-sans must not be empty');
    }
    if (args.selectors.length === 0) {
        args.selectors = DEFAULT_SELECTORS.slice();
    }
    if (!args.geckodriverLogPath) {
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        args.geckodriverLogPath = path.join(ROOT_DIR, 'ztemp', `geckodriver-android-${timestamp}.log`);
    }
    return args;
}

function requireValue(argv, index, optionName) {
    const value = argv[index];
    if (!value || value.startsWith('--')) {
        throw new Error(`${optionName} requires a value`);
    }
    return value;
}

function detectSingleDeviceSerial() {
    const output = childProcess.execFileSync('adb', ['devices'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const devices = output
        .split(/\r?\n/)
        .slice(1)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => line.split(/\s+/))
        .filter((parts) => parts[1] === 'device')
        .map((parts) => parts[0]);

    if (devices.length === 1) return devices[0];
    if (devices.length === 0) {
        throw new Error('No authorized ADB devices found. Connect a device or pass --serial.');
    }
    throw new Error(`Multiple ADB devices found (${devices.join(', ')}). Pass --serial.`);
}

function findExecutableOnPath(name) {
    const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const entry of pathEntries) {
        const candidate = path.join(entry, name);
        if (fs.existsSync(candidate)) return candidate;
    }
    return '';
}

function runAdb(serial, adbArgs, options = {}) {
    return childProcess.execFileSync('adb', ['-s', serial, ...adbArgs], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: options.timeoutMs || ADB_COMMAND_TIMEOUT_MS,
    }).trim();
}

function dumpFenixUi(args) {
    const remotePath = '/sdcard/affo-android-firefox-ui.xml';
    runAdb(args.serial, ['shell', 'uiautomator', 'dump', remotePath]);
    return parseUiNodes(runAdb(args.serial, ['shell', 'cat', remotePath]));
}

function tapUiNode(args, node) {
    if (!node || !node.bounds) {
        throw new Error('Cannot tap an Android UI node without bounds.');
    }
    const x = Math.round((node.bounds.left + node.bounds.right) / 2);
    const y = Math.round((node.bounds.top + node.bounds.bottom) / 2);
    runAdb(args.serial, ['shell', 'input', 'tap', String(x), String(y)]);
}

function findUiNode(nodes, attribute, value) {
    return nodes.find((node) => node[attribute] === value);
}

function dismissFenixStartupPrompts(args, report, phase) {
    const actions = [];
    for (let step = 0; step < 4; step += 1) {
        const nodes = dumpFenixUi(args);
        if (findUiNode(nodes, 'text', 'Welcome to Firefox')) {
            throw new Error('Firefox onboarding was not skipped by automationtest. Check the Firefox build and ADB debugging before retrying.');
        }
        const vpnPrompt = findUiNode(nodes, 'text', 'Try Firefox’s built-in VPN');
        const notNowNode = vpnPrompt && findUiNode(nodes, 'text', 'Not now');
        if (notNowNode) {
            tapUiNode(args, notNowNode);
            actions.push('VPN: Not now');
            continue;
        }
        const cfrDismiss = findUiNode(nodes, 'resource-id', 'cfr.dismiss');
        if (cfrDismiss) {
            tapUiNode(args, cfrDismiss);
            actions.push('cfr.dismiss');
            continue;
        }
        break;
    }
    report.fenixStartupPrompts ??= [];
    report.fenixStartupPrompts.push({ phase, actions });
}

function collectDevicePreflight(args) {
    const state = runAdb(args.serial, ['get-state']);
    if (state !== 'device') {
        throw new Error(`ADB target ${args.serial} is in state ${state || 'unknown'}; expected device.`);
    }

    const userId = runAdb(args.serial, ['shell', 'am', 'get-current-user']);
    const avdName = args.serial.startsWith('emulator-')
        ? runAdb(args.serial, ['emu', 'avd', 'name']).split(/\r?\n/)[0].trim()
        : null;
    const androidVersion = runAdb(args.serial, ['shell', 'getprop', 'ro.build.version.release']);
    const approved = isApprovedFirefoxReset(args.approvedTarget, args.packageName, userId, avdName, androidVersion);
    if (!approved && !args.allowUnapprovedTarget) {
        throw new Error('Target outside standing approval: ' + JSON.stringify({
            serial: args.serial, package: args.packageName, userId, avdName, androidVersion
        }) + '. Use --allow-unapproved-target only with explicit approval for this target.');
    }

    const packagePath = runAdb(args.serial, ['shell', 'pm', 'path', '--user', userId, args.packageName]);
    if (!packagePath.startsWith('package:')) {
        throw new Error(`Firefox package ${args.packageName} is not installed on ${args.serial}.`);
    }

    runAdb(args.serial, ['shell', 'input', 'keyevent', 'KEYCODE_WAKEUP']);
    try {
        runAdb(args.serial, ['shell', 'wm', 'dismiss-keyguard']);
    } catch (error) {
        // Secure keyguards cannot be dismissed by ADB; the later session error and
        // captured trace remain the authoritative failure evidence.
    }

    const packageDetails = runAdb(args.serial, ['shell', 'dumpsys', 'package', args.packageName]);
    const versionMatch = packageDetails.match(/^\s*versionName=(.+)$/m);
    const forwards = runAdb(args.serial, ['forward', '--list'])
        .split(/\r?\n/)
        .filter((line) => line.startsWith(`${args.serial} `));
    let debuggerSockets = [];
    try {
        debuggerSockets = runAdb(args.serial, ['shell', 'cat', '/proc/net/unix'])
            .split(/\r?\n/)
            .filter((line) => line.includes('firefox-debugger-socket'));
    } catch (error) {
        debuggerSockets = [`unavailable: ${error.message}`];
    }

    const warnings = [];
    if (forwards.length > 1) {
        warnings.push(`Multiple ADB forwards already exist for ${args.serial}; inspect stale RDP/CDP forwards before retrying a failed launch.`);
    }
    if (debuggerSockets.length > 1) {
        warnings.push(`Multiple Firefox debugger sockets already exist for ${args.packageName}; force-stop only the approved package before retrying.`);
    }

    return {
        state,
        model: runAdb(args.serial, ['shell', 'getprop', 'ro.product.model']),
        androidVersion,
        userId,
        avdName,
        packagePath,
        firefoxVersion: versionMatch ? versionMatch[1].trim() : '',
        existingForwards: forwards,
        debuggerSockets,
        warnings,
    };
}

function readLogTail(logPath, maxLines = 120) {
    try {
        const lines = fs.readFileSync(logPath, 'utf8').split(/\r?\n/);
        return lines.slice(-maxLines).join('\n').trim();
    } catch (error) {
        return `Unable to read geckodriver log: ${error.message}`;
    }
}

async function createAndroidFirefoxDriver(args) {
    const options = new firefox.Options()
        .enableMobile(args.packageName, args.activityName || null, args.serial);
    const mozOptions = options.get('moz:firefoxOptions');
    // Explicit intent arguments replace geckodriver's default VIEW/about:blank
    // arguments. Preserve those when adding the verified onboarding bypass.
    mozOptions.androidIntentArguments = [
        '-a', 'android.intent.action.VIEW', '-d', 'about:blank',
        '--ez', 'automationtest', 'true',
    ];
    if (mozOptions.deviceSerial) {
        mozOptions.androidDeviceSerial = mozOptions.deviceSerial;
        delete mozOptions.deviceSerial;
    }
    options.set('moz:firefoxOptions', mozOptions);

    const geckodriverPath = args.geckodriverPath || findExecutableOnPath('geckodriver');
    if (!geckodriverPath) {
        throw new Error('geckodriver was not found on PATH. Install it or pass --geckodriver.');
    }
    fs.mkdirSync(path.dirname(args.geckodriverLogPath), { recursive: true });
    const geckodriverLogFd = fs.openSync(args.geckodriverLogPath, 'w');
    const service = new firefox.ServiceBuilder(geckodriverPath)
        .enableVerboseLogging(true)
        .setStdio(['ignore', geckodriverLogFd, geckodriverLogFd]);

    if (args.expectAffo || args.testLineChange) service.addArguments('--allow-system-access');

    let driver;
    try {
        driver = await new Builder()
            .forBrowser('firefox')
            .setFirefoxOptions(options)
            .setFirefoxService(service)
            .build();
        await driver.manage().setTimeouts({
            pageLoad: args.timeoutMs,
            script: args.timeoutMs,
        });
    } catch (error) {
        if (driver) {
            try {
                await driver.quit();
            } catch (_quitError) {
                // Preserve the original startup/configuration failure.
            }
        }
        fs.closeSync(geckodriverLogFd);
        throw error;
    }

    return { driver, geckodriverLogFd };
}

async function installAddonIfRequested(driver, args, report) {
    if (args.skipAddon) {
        report.addonInstall = { skipped: true };
        return;
    }

    if (!fs.existsSync(args.xpiPath)) {
        throw new Error(`XPI not found at ${args.xpiPath}. Run npm run build:latest first, or pass --skip-addon.`);
    }

    try {
        const id = await driver.installAddon(args.xpiPath, true);
        report.addonInstall = {
            skipped: false,
            success: true,
            id,
            xpiPath: args.xpiPath,
        };
    } catch (error) {
        report.addonInstall = {
            skipped: false,
            success: false,
            xpiPath: args.xpiPath,
            error: error.message,
        };
        if (!args.allowAddonFailure) {
            throw error;
        }
    }
}

function openFenixUrl(args, url) {
    runAdb(args.serial, [
        'shell',
        'am',
        'start',
        '-a',
        'android.intent.action.VIEW',
        '-d',
        url,
        '--ez',
        'automationtest',
        'true',
        args.packageName,
    ]);
}

function restoreBookmarksIfRequested(args, report) {
    if (!args.seedBookmarks) {
        report.bookmarkSeed = { skipped: true };
        return;
    }

    const bookmarks = loadBookmarkList(args.bookmarkFile);
    report.bookmarkSeed = {
        skipped: false,
        success: false,
        bookmarkFile: args.bookmarkFile,
        requestedBookmarks: bookmarks,
    };
    if (bookmarks.length === 0) {
        report.bookmarkSeed.result = { ok: true, items: [] };
        report.bookmarkSeed.success = true;
        return;
    }

    const items = [];
    try {
        openFenixUrl(args, bookmarks[0] ? bookmarks[0].url : DEFAULT_URL);
        dismissFenixStartupPrompts(args, report, 'bookmarks');

        for (const bookmark of bookmarks) {
            openFenixUrl(args, bookmark.url);

            let nodes = dumpFenixUi(args);
            const cfrDismiss = nodes.find((node) => node['resource-id'] === 'cfr.dismiss');
            if (cfrDismiss) {
                tapUiNode(args, cfrDismiss);
                nodes = dumpFenixUi(args);
            }

            const moreOptions = findUiNode(nodes, 'content-desc', 'More options');
            if (!moreOptions) {
                throw new Error(`Android Firefox bookmark restoration could not find More options for ${bookmark.url}.`);
            }
            tapUiNode(args, moreOptions);
            nodes = dumpFenixUi(args);

            const existing = findUiNode(nodes, 'content-desc', 'Edit bookmark');
            if (existing) {
                runAdb(args.serial, ['shell', 'input', 'keyevent', 'KEYCODE_BACK']);
                items.push({ action: 'unchanged', ...bookmark });
                continue;
            }

            const bookmarkPage = findUiNode(nodes, 'content-desc', 'Bookmark page');
            if (!bookmarkPage) {
                throw new Error(`Android Firefox bookmark restoration could not find Bookmark page for ${bookmark.url}.`);
            }
            tapUiNode(args, bookmarkPage);
            nodes = dumpFenixUi(args);
            const saved = nodes.find((node) => (node.text || '').startsWith('Saved in '));
            if (!saved) {
                throw new Error(`Android Firefox did not confirm the bookmark for ${bookmark.url}.`);
            }
            items.push({ action: 'created', ...bookmark, confirmation: saved.text });
        }
    } finally {
        runAdb(args.serial, ['shell', 'am', 'force-stop', args.packageName]);
    }

    report.bookmarkSeed.result = { ok: true, items };
    report.bookmarkSeed.success = true;
}

function buildSubstackRouletteSeed(args) {
    const serif = args.seedSerif.trim();
    const sans = args.seedSans.trim();

    return {
        affoSubstackRoulette: true,
        affoSubstackRouletteSerif: [serif],
        affoSubstackRouletteSans: [sans],
        affoSubstackRouletteLineChangeEnabled: true,
        affoSubstackRouletteLineChangeRules: [{ source: 'Spectral', target: 'Sroulette Serif' }],
        affoFavorites: {
            [serif]: {
                fontName: serif === 'Charis' ? 'Charis SIL' : serif,
                variableAxes: {},
            },
            [sans]: {
                fontName: sans,
                variableAxes: {},
            },
        },
    };
}

async function seedSubstackRouletteIfRequested(driver, args, report) {
    if (!args.seedSubstackRoulette || args.skipAddon) return false;

    const seed = buildSubstackRouletteSeed(args);
    report.storageSeed = {
        type: 'substackRoulette',
        success: false,
        values: seed,
    };

    try {
        const frame = await driver.wait(
            until.elementLocated(By.css('#affo-left-toolbar-iframe')),
            args.timeoutMs,
        );
        await driver.switchTo().frame(frame);

        const result = await driver.executeAsyncScript(function (seedValues, done) {
            function fail(error) {
                done({
                    ok: false,
                    error: error && error.message ? error.message : String(error),
                });
            }

            try {
                if (typeof browser === 'undefined' || !browser.storage || !browser.storage.local) {
                    done({
                        ok: false,
                        error: 'browser.storage.local is unavailable in the extension frame',
                    });
                    return;
                }

                browser.storage.local.set(seedValues)
                    .then(function () {
                        return browser.storage.local.get(Object.keys(seedValues));
                    })
                    .then(function (values) {
                        done({
                            ok: true,
                            values: values,
                        });
                    }, fail);
            } catch (error) {
                fail(error);
            }
        }, seed);

        if (!result || !result.ok) {
            throw new Error(result && result.error ? result.error : 'Unknown storage seed failure');
        }

        report.storageSeed.success = true;
        report.storageSeed.confirmedValues = result.values;
        return true;
    } catch (error) {
        report.storageSeed.error = error.message;
        throw error;
    } finally {
        try {
            await driver.switchTo().defaultContent();
        } catch (error) {
            report.storageSeed.defaultContentError = error.message;
        }
    }
}

async function waitForDocument(driver, timeoutMs, waitComplete) {
    const startedAt = Date.now();
    let lastError = null;
    while (Date.now() - startedAt < timeoutMs) {
        try {
            const readyState = await driver.executeScript('return document.readyState');
            if (readyState === 'complete' || (!waitComplete && readyState === 'interactive')) {
                return readyState;
            }
        } catch (error) {
            lastError = error;
        }
        await driver.sleep(250);
    }
    const suffix = lastError ? ` Last script error: ${lastError.message}` : '';
    throw new Error(`Timed out waiting for document readiness.${suffix}`);
}

async function collectDomAndCss(driver, selectors) {
    return driver.executeScript(function (selectorList) {
        function textSnippet(el) {
            return (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 160);
        }

        function inspectElement(selector) {
            var el = document.querySelector(selector);
            if (!el) {
                return { selector: selector, found: false };
            }

            var style = getComputedStyle(el);
            var rect = el.getBoundingClientRect();
            return {
                selector: selector,
                found: true,
                tagName: el.tagName,
                id: el.id || '',
                className: String(el.className || ''),
                text: textSnippet(el),
                attributes: {
                    dataAffoFontType: el.getAttribute('data-affo-font-type'),
                    dataAffoFontName: el.getAttribute('data-affo-font-name'),
                    dataAffoFontWeight: el.getAttribute('data-affo-font-weight'),
                    dataAffoFontVariationSettings: el.getAttribute('data-affo-font-variation-settings'),
                },
                computedStyle: {
                    display: style.display,
                    visibility: style.visibility,
                    opacity: style.opacity,
                    position: style.position,
                    zIndex: style.zIndex,
                    width: style.width,
                    height: style.height,
                    fontFamily: style.fontFamily,
                    fontSize: style.fontSize,
                    fontWeight: style.fontWeight,
                    fontStyle: style.fontStyle,
                    fontStretch: style.fontStretch,
                    fontVariationSettings: style.fontVariationSettings,
                    lineHeight: style.lineHeight,
                    letterSpacing: style.letterSpacing,
                    color: style.color,
                    backgroundColor: style.backgroundColor,
                    backgroundImage: style.backgroundImage,
                },
                rect: {
                    left: rect.left,
                    top: rect.top,
                    width: rect.width,
                    height: rect.height,
                },
                inlineStyle: el.getAttribute('style') || '',
                outerHTML: el.outerHTML ? el.outerHTML.slice(0, 500) : '',
            };
        }

        var affoStyleIds = [
            'a-font-face-off-style-body',
            'a-font-face-off-style-serif',
            'a-font-face-off-style-sans',
            'a-font-face-off-style-mono',
            'a-font-face-off-style-substack-roulette-beige',
            'a-font-face-off-style-substack-roulette-dimming',
            'affo-left-toolbar-iframe',
            'affo-quick-pick-overlay',
        ];

        return {
            title: document.title,
            url: location.href,
            readyState: document.readyState,
            userAgent: navigator.userAgent,
            viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
            affo: {
                markedElementCount: document.querySelectorAll('[data-affo-font-type]').length,
                protectedElementCount: document.querySelectorAll('[data-affo-protected]').length,
                styleIds: affoStyleIds.map(function (id) {
                    var node = document.getElementById(id);
                    return {
                        id: id,
                        found: !!node,
                        tagName: node ? node.tagName : '',
                        textLength: node && node.textContent ? node.textContent.length : 0,
                    };
                }),
                fontLinks: Array.from(document.querySelectorAll('link[id^="a-font-face-off-style-"]')).map(function (link) {
                    return {
                        id: link.id,
                        href: link.href,
                    };
                }),
            },
            selectors: selectorList.map(inspectElement),
        };
    }, selectors);
}

async function startFontFixture(serial) {
    const server = http.createServer((_request, response) => {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(`<!doctype html><html><head><title>AFFO font fixture</title></head>
            <body style="font-family: Arial, sans-serif">
                <p id="first">First paragraph in Arial</p>
                <p id="fallback" style="font-family: Georgia, Arial, serif">Fallback</p>
            </body></html>`);
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    let port;
    try {
        port = runAdb(serial, ['reverse', 'tcp:0', 'tcp:' + server.address().port]);
    } catch (error) {
        server.close();
        throw error;
    }
    return {
        url: 'http://127.0.0.1:' + port + '/',
        close() {
            server.close();
            runAdb(serial, ['reverse', '--remove', 'tcp:' + port]);
        },
    };
}

async function testLineChange(driver, args, url) {
    if (await driver.getCurrentUrl() !== url) await driver.get(url);
    const pageInfo = await checkPageInfo(driver, url, args.timeoutMs);
    const source = await driver.getWindowHandle();
    const open = () => driver.executeScript("window.postMessage({type:'openPopup'}, '*')");
    const find = label => driver.wait(() => {
        const nodes = dumpFenixUi(args);
        const prompt = nodes.find(node => ['Okay, Got It', 'Okay'].includes(node.text));
        if (prompt) {
            tapUiNode(args, prompt);
            return false;
        }
        return nodes.find(node => node.enabled === 'true' &&
            [node.text, node['content-desc'], node['resource-id']].includes(label));
    }, 30000, 'Missing Android control ' + label);
    const tap = async label => tapUiNode(args, await find(label));
    await open();
    const preview = await find('line-preview-title');
    const buttons = await find('line-apply');
    const substitutions = await find('line-substitutions-title');
    assert.ok(preview.bounds.bottom <= buttons.bounds.top && buttons.bounds.bottom <= substitutions.bounds.top,
        JSON.stringify([preview.bounds, buttons.bounds, substitutions.bounds]));
    await tap('line-out-grip');
    await find('line-source');
    await tap('line-in-grip');
    await find('line-font-display');
    await tap('line-in-grip');
    await tap('line-apply');
    const remove = 'Remove substitution for Arial';
    await find(remove);
    await tap('Highlight');
    await find('Clear highlight');
    assert.equal((await driver.getAllWindowHandles()).length, 2, 'Highlight keeps the editor open');
    await driver.switchTo().window(source);
    const read = script => driver.executeScript('return ' + script);
    assert.deepEqual(await read("[...CSS.highlights.get('affo-line-change')].map(range => range.startContainer.parentElement.id)"), ['first']);
    assert.equal(await read("getComputedStyle(document.getElementById('first')).fontFamily"), 'Georgia');
    assert.match(await read("getComputedStyle(document.getElementById('fallback')).fontFamily"), /Georgia,.*Arial/);
    await tap('Clear highlight');
    await driver.wait(() => read("!CSS.highlights.has('affo-line-change')"), 10000, 'Clear removes the article highlight');
    await open();
    await tap(remove);
    assert.equal((await driver.getAllWindowHandles()).length, 2, 'Reopen reuses the editor');
    await tap('Close editor and return to page');
    await driver.wait(async () => (await driver.getAllWindowHandles()).length === 1, 15000, 'Close removes editor');
    await driver.wait(() => read("getComputedStyle(document.getElementById('first')).fontFamily.startsWith('Arial')"), 10000, 'Removing the substitution restores Arial');
    return { pageInfo, checked: ['section order', 'grips', 'Add Sub', 'Highlight on source page', 'Clear highlight', 'editor reuse', 'remove substitution', 'return and close'] };
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        printUsage();
        return;
    }

    const { targets, defaultEmulator } = loadTargets();
    if (!args.serial && !args.targetAlias) {
        if (defaultEmulator) args.targetAlias = defaultEmulator;
        else args.serial = detectSingleDeviceSerial();
    }
    const resolved = resolveTarget(targets, { alias: args.targetAlias, serial: args.serial });
    if (!args.serial) args.serial = resolved.target.serial;
    args.approvedTarget = resolved?.target || null;

    const report = {
        inspectedAt: new Date().toISOString(),
        requested: {
            url: args.url,
            serial: args.serial,
            packageName: args.packageName,
            activityName: args.activityName,
            allowClearPackageData: args.allowClearPackageData,
            allowUnapprovedTarget: args.allowUnapprovedTarget,
            preflightOnly: args.preflightOnly,
            selectors: args.selectors,
            skipAddon: args.skipAddon,
            seedBookmarks: args.seedBookmarks,
            bookmarkFile: args.bookmarkFile,
            expectAffo: args.expectAffo,
            seedSubstackRoulette: args.seedSubstackRoulette,
            seedNormalProfile: args.seedNormalProfile,
            restoreNormalProfileOnly: args.restoreNormalProfileOnly,
            seedSerif: args.seedSerif,
            seedSans: args.seedSans,
            settleMs: args.settleMs,
            geckodriverLogPath: args.geckodriverLogPath,
        },
    };

    let driver;
    let geckodriverLogFd;
    let sessionCreated = false;
    let stayAwakeEnabled = false;
    let fixture;
    try {
        report.devicePreflight = collectDevicePreflight(args);
        if (!args.preflightOnly) {
            runAdb(args.serial, ['shell', 'svc', 'power', 'stayon', 'true', 'usb']);
            stayAwakeEnabled = true;
            report.devicePreflight.stayAwakeEnabled = true;
        }
        if (args.preflightOnly) {
            report.preflightOnly = true;
        } else if (args.restoreNormalProfileOnly) {
            await restoreNormalProfile(args, report, runAdb);
        } else {
            const driverContext = await createAndroidFirefoxDriver(args);
            driver = driverContext.driver;
            geckodriverLogFd = driverContext.geckodriverLogFd;
            sessionCreated = true;
            await installAddonIfRequested(driver, args, report);
            if (args.testLineChange) fixture = await startFontFixture(args.serial);
            const inspectionUrl = args.url || fixture.url;
            await driver.get(inspectionUrl);
            report.documentReadyState = await waitForDocument(driver, args.timeoutMs, args.waitComplete);
            if (await seedSubstackRouletteIfRequested(driver, args, report)) {
                await driver.get(inspectionUrl);
                report.documentReadyStateAfterSeed = await waitForDocument(driver, args.timeoutMs, args.waitComplete);
            }
            if (args.settleMs > 0) {
                await driver.sleep(args.settleMs);
            }
            dismissFenixStartupPrompts(args, report, 'inspection');
            report.inspection = await collectDomAndCss(driver, args.selectors);
            if (args.expectAffo) {
                report.inspection.affo.pageInfo = await checkPageInfo(driver, report.inspection.url, args.timeoutMs);
            }
            if (args.testLineChange) report.lineChange = await testLineChange(driver, args, fixture.url);
        }
    } catch (error) {
        report.error = error.message;
        report.stack = error.stack;
        process.exitCode = 1;
    } finally {
        if (driver) {
            try {
                await driver.quit();
            } catch (error) {
                report.quitError = error.message;
            }
        }
        if (fixture) fixture.close();
        if (geckodriverLogFd != null) {
            fs.closeSync(geckodriverLogFd);
        }
        if (sessionCreated) {
            try {
                restoreBookmarksIfRequested(args, report);
            } catch (error) {
                report.bookmarkSeed = { ...(report.bookmarkSeed || {}), success: false, error: error.message };
                if (!report.error) {
                    report.error = error.message;
                    report.stack = error.stack;
                    process.exitCode = 1;
                }
            }
            try {
                await restoreNormalProfile(args, report, runAdb);
            } catch (error) {
                report.normalProfileSeed = { ...report.normalProfileSeed, success: false, error: error.message };
                if (!report.error) {
                    report.error = error.message;
                    report.stack = error.stack;
                }
                process.exitCode = 1;
            }
        }
        if (stayAwakeEnabled) {
            try {
                runAdb(args.serial, ['shell', 'svc', 'power', 'stayon', 'false', 'usb']);
                report.devicePreflight.stayAwakeDisabledDuringCleanup = true;
            } catch (error) {
                report.devicePreflight.stayAwakeCleanupError = error.message;
                if (!report.error) {
                    report.error = `Could not disable USB stay-awake during cleanup: ${error.message}`;
                    process.exitCode = 1;
                }
            }
        }
    }

    if (report.error && fs.existsSync(args.geckodriverLogPath)) {
        report.geckodriverLogTail = readLogTail(args.geckodriverLogPath);
    }

    const json = JSON.stringify(report, null, 2);
    if (args.outPath) {
        fs.mkdirSync(path.dirname(args.outPath), { recursive: true });
        fs.writeFileSync(args.outPath, json + '\n');
        console.log(`Wrote ${args.outPath}`);
    } else {
        console.log(json);
    }
}

if (require.main === module) {
    main().catch((error) => {
        console.error(error.stack || error.message);
        process.exitCode = 1;
    });
}

module.exports = { parseArgs };
