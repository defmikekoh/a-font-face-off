#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');

const ROOT_DIR = path.resolve(__dirname, '..');
const DEFAULT_CONFIG = path.join(ROOT_DIR, 'ztemp', 'android-targets.json');

function loadTargets(configPath = process.env.AFFO_ANDROID_TARGETS || DEFAULT_CONFIG) {
    if (!fs.existsSync(configPath)) return { configPath, targets: {} };
    let config;
    try {
        config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (error) {
        throw new Error(`Could not read Android target config ${configPath}: ${error.message}`);
    }
    if (!config || typeof config.targets !== 'object' || Array.isArray(config.targets)) {
        throw new Error(`Android target config ${configPath} must contain a targets object.`);
    }
    const { targets, defaultEmulator } = config;
    if (defaultEmulator !== undefined) {
        const target = targets[defaultEmulator];
        if (!target?.avdName || !/^emulator-\d+$/.test(target.serial) || !target.androidVersion) {
            throw new Error(`Invalid defaultEmulator in ${configPath}. Configure an emulator alias with serial, avdName and androidVersion.`);
        }
    }
    return { configPath, targets, defaultEmulator };
}

function resolveTarget(targets, { alias, serial }) {
    if (alias) {
        const target = targets[alias];
        if (!target) throw new Error(`Unknown Android target alias "${alias}".`);
        if (serial && target.serial !== serial) {
            throw new Error(`Target "${alias}" uses serial ${target.serial}, not ${serial}.`);
        }
        return { alias, target };
    }
    const match = Object.entries(targets).find(([, target]) => target.serial === serial);
    return match ? { alias: match[0], target: match[1] } : null;
}

function isApprovedFirefoxReset(target, packageName, userId, avdName, androidVersion) {
    if (!target || userId !== '0') return false;
    const configuredFirefox = Object.entries(target.browsers || {}).some(
        ([browser, pkg]) => browser.startsWith('firefox') && pkg === packageName
    );
    if (!configuredFirefox) return false;
    const operations = target.approvedOperations || [];
    if (!operations.includes('firefox-profile-reset')) return false;
    if (target.androidVersion && target.androidVersion !== androidVersion) return false;
    if (target.avdName && target.avdName !== avdName) return false;
    return true;
}

module.exports = { DEFAULT_CONFIG, loadTargets, resolveTarget, isApprovedFirefoxReset };
