// Left toolbar iframe script
(function() {
    'use strict';
    
    // This script runs in the iframe context
    let waitForItVisualState = false;
    const touchToolbarEligible = /Mobile|Tablet|Android/i.test(navigator.userAgent) ||
        'ontouchstart' in window ||
        navigator.maxTouchPoints > 0;
    const touchToolbarButtons = [
        'faceoff-button',
        'whatfont-button',
        'hide-toolbar-button',
        'close-tab-button',
        'page-up-button',
        'page-down-button'
    ];
    const nonTouchToolbarButtons = [
        'faceoff-button',
        'whatfont-button',
        'hide-toolbar-button'
    ];

    function getToolbarButtonIds() {
        return touchToolbarEligible ? touchToolbarButtons : nonTouchToolbarButtons;
    }
    
    // Initialize WhatFont by sending message to parent
    function initWhatFont() {
        // Send message to parent window to handle WhatFont
        parent.postMessage({ type: 'initWhatFont' }, '*');
    }

    // WhatFont long-press — trigger Wait For It apply
    function whatfontLongpress() {
        parent.postMessage({ type: 'whatfontLongpress' }, '*');
    }
    
    // Hide toolbar
    function hideToolbar() {
        // Send message to parent window to hide toolbar
        parent.postMessage({ type: 'hideToolbar' }, '*');
    }
    
    // Close current tab
    function closeTab() {
        // Send message to parent window to close tab
        parent.postMessage({ type: 'closeTab' }, '*');
    }
    
    // Page up functionality
    function pageUp() {
        // Send message to parent window to scroll up
        parent.postMessage({ type: 'pageUp' }, '*');
    }
    
    // Page up longpress functionality
    function pageUpLongpress() {
        // Send message to parent window to scroll up with longpress
        parent.postMessage({ type: 'pageUpLongpress' }, '*');
    }
    
    // Page down functionality  
    function pageDown() {
        // Send message to parent window to scroll down
        parent.postMessage({ type: 'pageDown' }, '*');
    }
    
    // Page down longpress functionality  
    function pageDownLongpress() {
        // Send message to parent window to scroll down with longpress
        parent.postMessage({ type: 'pageDownLongpress' }, '*');
    }
    
    // Open extension popup  
    function openPopup() {
        // Send message to parent window to handle popup opening with domain context
        parent.postMessage({ type: 'openPopup' }, '*');
    }

    // Show SVG based on theme (exactly like Essential)
    function showSVG(svgs, theme, additionalClass) {
        svgs.forEach((svg) => {
            if (
                svg.classList.contains(theme) &&
                (!additionalClass || svg.classList.contains(additionalClass))
            ) {
                svg.style.display = 'block';
            } else {
                svg.style.display = 'none';
            }
        });
    }
    
    // Apply icon theme to all buttons
    async function applyIconTheme() {
        // Get icon theme setting
        let iconTheme = 'heroIcons'; // default
        try {
            const browserAPI = typeof browser !== 'undefined' ? browser : chrome;
            const data = await browserAPI.storage.local.get(['affoIconTheme']);
            iconTheme = data.affoIconTheme || 'heroIcons';
        } catch (e) {
            console.error('[Left Toolbar] Error getting icon theme, using default:', e);
        }
        
        // Apply theme to all buttons with themed icons
        const themedButtons = ['faceoff-button', 'whatfont-button', 'hide-toolbar-button', 'close-tab-button', 'page-up-button', 'page-down-button'];
        themedButtons.forEach(buttonId => {
            const button = document.getElementById(buttonId);
            if (button) {
                const svgs = button.querySelectorAll('svg');
                if (buttonId === 'whatfont-button') {
                    showSVG(svgs, iconTheme, waitForItVisualState ? 'waitForItIcon' : 'defaultIcon');
                } else {
                    showSVG(svgs, iconTheme);
                }
            }
        });
    }

    function applyWaitForItState(enabled) {
        waitForItVisualState = !!enabled;
        const whatfontButton = document.getElementById('whatfont-button');
        if (!whatfontButton) return;
        whatfontButton.title = waitForItVisualState ? 'Wait For It Ready (tap: Font Inspector, hold: apply fonts)' : 'Font Inspector';
        whatfontButton.classList.toggle('wait-for-it-indicator', waitForItVisualState);
        applyIconTheme();
    }

    // Show quick-pick menu (signal parent to show it)
    function showQuickPickMenu() {
        parent.postMessage({ type: 'showQuickPickMenu' }, '*');
    }

    // Initialize event listeners - EXACTLY like Essential
    document.addEventListener('DOMContentLoaded', function() {
        // Get Essential-style divs
        const toolbarDiv = document.getElementById('toolbar');
        const menuDiv = document.getElementById('menu');
        
        if (!toolbarDiv || !menuDiv) {
            console.error('[Left Toolbar] Toolbar divs not found!');
            return;
        }
        
        // Set up toolbar as vertical like Essential does for left position
        toolbarDiv.classList.add('vertical');
        menuDiv.classList.add('vertical');
        toolbarDiv.style.width = '100%';
        menuDiv.style.width = '50%';
        toolbarDiv.style.left = '0';
        menuDiv.style.right = '0';
        
        // Show touch-only navigation/close controls only on touch devices.
        const buttons = getToolbarButtonIds();
        
        buttons.forEach(buttonId => {
            const button = document.getElementById(buttonId);
            if (button) {
                button.style.display = 'flex';
                button.style.width = '100%';
                button.style.alignItems = 'center';
                button.style.justifyContent = 'center';
                toolbarDiv.appendChild(button);
            }
        });
        
        // Get button references after they're moved to toolbar
        const faceoffButton = document.getElementById('faceoff-button');
        const whatfontButton = document.getElementById('whatfont-button');
        const hideToolbarButton = document.getElementById('hide-toolbar-button');
        const closeTabButton = document.getElementById('close-tab-button');
        const pageUpButton = document.getElementById('page-up-button');
        const pageDownButton = document.getElementById('page-down-button');
        
        // Helper function to handle button press with proper touch handling and longpress support
        function handleButtonPress(button, callback, logMessage, longPressCallback) {
            let pressTimer = null;
            let isLongPress = false;
            let ignoreNextClick = false;
            const canSwipe = button === faceoffButton;
            let start = null;
            let moved = false;

            function trackSwipe(touch) {
                if (!start || isLongPress) return false;
                const dx = touch.clientX - start.x;
                const dy = Math.abs(touch.clientY - start.y);
                if (!moved && Math.hypot(dx, dy) < 10) return false;
                moved = true;
                clearPressTimer();
                // A scroll or leftward drag must never become a tap on release.
                if (dy > dx || dx < 0) start = null;
                const ready = dx >= 48 && dy <= dx * 0.7;
                button.classList.toggle('swipe-ready', ready);
                return ready;
            }

            if (canSwipe) {
                button.addEventListener('touchmove', event => {
                    if (event.touches.length !== 1) {
                        start = null;
                        moved = true;
                        clearPressTimer();
                        button.classList.remove('swipe-ready');
                        return;
                    }
                    trackSwipe(event.touches[0]);
                }, { passive: true });
            }

            function clearPressTimer() {
                if (pressTimer) {
                    clearTimeout(pressTimer);
                    pressTimer = null;
                }
            }

            function runButtonAction(action) {
                button.classList.add('pressed');
                button.blur();
                setTimeout(() => {
                    button.classList.remove('pressed');
                    action();
                }, 20);
            }
            
            // Handle click/tap
            button.addEventListener('click', function(e) {
                e.preventDefault();
                if (ignoreNextClick) {
                    ignoreNextClick = false;
                    isLongPress = false;
                    return;
                }
                if (!isLongPress) {
                    runButtonAction(callback);
                }
                isLongPress = false;
            });
            
            // Handle longpress if callback provided
            if (longPressCallback) {
                button.addEventListener('mousedown', function(_e) {
                    isLongPress = false;
                    clearPressTimer();
                    pressTimer = setTimeout(() => {
                        pressTimer = null;
                        isLongPress = true;
                        runButtonAction(longPressCallback);
                    }, 500); // 500ms for longpress
                });

                button.addEventListener('mouseup', function(_e) {
                    clearPressTimer();
                });

                button.addEventListener('mouseleave', function(_e) {
                    clearPressTimer();
                    isLongPress = false;
                });
            }

            // Handle short taps on touch directly and swallow the synthetic click.
            button.addEventListener('touchstart', function(e) {
                ignoreNextClick = false;
                isLongPress = false;
                clearPressTimer();
                if (canSwipe) {
                    moved = e.touches.length !== 1;
                    start = null;
                    if (moved) return;
                    const touch = e.touches[0];
                    start = { x: touch.clientX, y: touch.clientY };
                }
                if (longPressCallback) {
                    pressTimer = setTimeout(() => {
                        pressTimer = null;
                        isLongPress = true;
                        runButtonAction(longPressCallback);
                    }, 500);
                }
            }, { passive: true });

            button.addEventListener('touchend', function(e) {
                e.preventDefault();
                ignoreNextClick = true;
                clearPressTimer();
                const swiped = canSwipe && !e.touches.length && trackSwipe(e.changedTouches[0]);
                start = null;
                button.classList.remove('swipe-ready');
                if (swiped) runButtonAction(longPressCallback);
                else if (!isLongPress && !moved && (!canSwipe || !e.touches.length)) runButtonAction(callback);
                isLongPress = false;
            }, { passive: false });

            button.addEventListener('touchcancel', function(_e) {
                ignoreNextClick = true;
                clearPressTimer();
                isLongPress = false;
                start = null;
                button.classList.remove('pressed', 'swipe-ready');
            }, { passive: true });
        }

        // Add click handlers with pressed animation like essential-buttons-toolbar
        if (faceoffButton) {
            handleButtonPress(
                faceoffButton,
                showQuickPickMenu,  // Short click → show menu
                '[Left Toolbar] Face-off button clicked',
                openPopup  // Long press → open popup
            );
        }
        
        if (whatfontButton) {
            handleButtonPress(whatfontButton, initWhatFont, '[Left Toolbar] WhatFont button clicked', whatfontLongpress);
        }
        
        handleButtonPress(hideToolbarButton, hideToolbar, '[Left Toolbar] Hide toolbar button clicked');
        handleButtonPress(closeTabButton, closeTab, '[Left Toolbar] Close tab button clicked');
        handleButtonPress(pageUpButton, pageUp, '[Left Toolbar] Page up button clicked', pageUpLongpress);
        handleButtonPress(pageDownButton, pageDown, '[Left Toolbar] Page down button clicked', pageDownLongpress);
        
        // Essential uses CSS-only sizing - no JavaScript button sizing needed
        // Let CSS aspect-ratio and iframe width handle all sizing automatically
        
        // Apply icon theme after everything is set up
        applyIconTheme();
        
    });
    
    // Apply transparency to the entire body like essential-buttons-toolbar
    function applyTransparency(transparency) {
        document.body.style.opacity = transparency;
    }
    
    // Listen for messages from parent window
    window.addEventListener('message', function(event) {
        if (event.data?.type === 'affoEditorState' && event.source === parent) {
            const button = document.getElementById('faceoff-button');
            button.classList.toggle('editor-open', event.data.open);
            button.title = event.data.open ? 'Quick Pick · Hold or swipe right to resume AFFO' : 'Quick Pick · Hold or swipe right to open AFFO';
        } else if (event.data?.type === 'affoLineHighlight' && event.source === parent) {
            const inspector = document.getElementById('whatfont-button');
            let clear = document.getElementById('line-clear');
            if (!clear) {
                clear = document.createElement('button');
                clear.id = 'line-clear';
                clear.className = 'toolbar-button';
                clear.title = 'Clear highlight';
                clear.setAttribute('aria-label', clear.title);
                clear.textContent = '✕';
                clear.style.background = '#ffe471';
                clear.style.color = '#171a13';
                clear.onclick = () => parent.postMessage({ type: 'affoClearLineHighlight' }, '*');
                inspector.after(clear);
            }
            inspector.style.display = event.data.active ? 'none' : 'flex';
            clear.style.display = event.data.active ? 'block' : 'none';
        } else if (event.data.type === 'updateStyles') {
            const styles = event.data.styles;
            applyTransparency(styles.transparency);
        } else if (event.data.type === 'updateIconTheme') {
            applyIconTheme();
        } else if (event.data.type === 'updateWaitForItState') {
            applyWaitForItState(event.data.enabled === true);
        }
    });
    
    // Apply default transparency on load (will be overridden by parent)
    document.addEventListener('DOMContentLoaded', function() {
        // Don't apply default transparency here - wait for parent to send the setting
    });
    
})();
