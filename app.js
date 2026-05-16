// Point PDF.js to the worker script
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const AppState = {
    pdfInstance: null,
    totalPages: 0,
    currentPage: 1,
    isRendering: false,
    textCacheMap: new Map(),
    speechSynthesis: window.speechSynthesis,
    activeUtterance: null,
    isSpeechPaused: false
};

const DOM = {
    themeToggle: document.getElementById('theme-toggle'),
    dropZoneTrigger: document.getElementById('drop-zone-trigger'),
    localFileLoader: document.getElementById('local-file-loader'),
    runtimeErrorLogger: document.getElementById('runtime-error-logger'),
    workspaceGrid: document.getElementById('workspace-grid'),
    voiceEngineSelect: document.getElementById('voice-engine-select'),
    narratorSpeedSlider: document.getElementById('narrator-speed-slider'),
    speedIndicatorLbl: document.getElementById('speed-indicator-lbl'),
    audioPlayBtn: document.getElementById('audio-play-btn'),
    audioPauseBtn: document.getElementById('audio-pause-btn'),
    audioStopBtn: document.getElementById('audio-stop-btn'),
    terminalTextView: document.getElementById('terminal-text-view'),
    viewportSpinner: document.getElementById('viewport-spinner'),
    pdfPrimaryCanvas: document.getElementById('pdf-primary-canvas'),
    prevPageTrigger: document.getElementById('prev-page-trigger'),
    nextPageTrigger: document.getElementById('next-page-trigger'),
    uiCurrentPage: document.getElementById('ui-current-page'),
    uiTotalPages: document.getElementById('ui-total-pages'),
    terminalFeedPanel: document.querySelector('.terminal-feed')
};

document.addEventListener('DOMContentLoaded', () => {
    initializeThemeModule();
    populateSystemVoices();
    bindEventInterceptors();
    initializeDragAndDrop();
});

function bindEventInterceptors() {
    DOM.localFileLoader.addEventListener('change', handleFileSelection);
    DOM.prevPageTrigger.addEventListener('click', () => adjustPageNavigation(-1));
    DOM.nextPageTrigger.addEventListener('click', () => adjustPageNavigation(1));
    
    DOM.audioPlayBtn.addEventListener('click', triggerPlayback);
    DOM.audioPauseBtn.addEventListener('click', pausePlayback);
    DOM.audioStopBtn.addEventListener('click', stopPlayback);
    
    DOM.narratorSpeedSlider.addEventListener('input', (e) => {
        DOM.speedIndicatorLbl.textContent = `${parseFloat(e.target.value).toFixed(1)}x`;
        if (AppState.activeUtterance && AppState.speechSynthesis.speaking && !AppState.isSpeechPaused) {
            triggerPlayback(); // Restart with new speed
        }
    });

    if (AppState.speechSynthesis && AppState.speechSynthesis.onvoiceschanged !== undefined) {
        AppState.speechSynthesis.onvoiceschanged = populateSystemVoices;
    }
}

function initializeThemeModule() {
    DOM.themeToggle.addEventListener('click', () => {
        const docNode = document.documentElement;
        docNode.setAttribute('data-theme', docNode.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    });
}

function populateSystemVoices() {
    if (!AppState.speechSynthesis) return;
    const voices = AppState.speechSynthesis.getVoices();
    DOM.voiceEngineSelect.innerHTML = '';
    
    if (voices.length === 0) {
        DOM.voiceEngineSelect.innerHTML = '<option value="native">System Default Voice</option>';
        return;
    }

    voices.forEach(voice => {
        const option = document.createElement('option');
        option.textContent = `${voice.name} (${voice.lang})`;
        option.value = voice.name;
        DOM.voiceEngineSelect.appendChild(option);
    });
}

function initializeDragAndDrop() {
    DOM.dropZoneTrigger.addEventListener('click', () => DOM.localFileLoader.click());
    
    ['dragenter', 'dragover'].forEach(eventName => {
        DOM.dropZoneTrigger.addEventListener(eventName, (e) => {
            e.preventDefault();
            DOM.dropZoneTrigger.classList.add('drag-over');
        }, false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
        DOM.dropZoneTrigger.addEventListener(eventName, (e) => {
            e.preventDefault();
            DOM.dropZoneTrigger.classList.remove('drag-over');
        }, false);
    });

    DOM.dropZoneTrigger.addEventListener('drop', (e) => {
        const files = e.dataTransfer.files;
        if (files.length > 0 && files[0].type === 'application/pdf') {
            processLocalPDF(files[0]);
        } else {
            showError('Invalid file type. Please upload a standard PDF file.');
        }
    });
}

function handleFileSelection(event) {
    const files = event.target.files;
    if (files.length > 0) {
        processLocalPDF(files[0]);
    }
}

function processLocalPDF(file) {
    hideError();
    stopPlayback();

    const fileReader = new FileReader();
    DOM.viewportSpinner.classList.remove('hidden');

    fileReader.onload = async (e) => {
        try {
            const typedArray = new Uint8Array(e.target.result);
            const loadingTask = pdfjsLib.getDocument({ data: typedArray });
            
            AppState.pdfInstance = await loadingTask.promise;
            AppState.totalPages = AppState.pdfInstance.numPages;
            AppState.currentPage = 1;
            AppState.textCacheMap.clear();

            DOM.uiTotalPages.textContent = AppState.totalPages;
            DOM.workspaceGrid.classList.remove('hidden');

            await renderPage();
            
            // Auto-start reading after a short delay to let user orient themselves
            setTimeout(() => { triggerPlayback(); }, 800);
            
        } catch (error) {
            console.error('Error loading PDF:', error);
            showError('Could not process this file. It may be corrupted, encrypted, or not a valid PDF.');
            DOM.viewportSpinner.classList.add('hidden');
        }
    };

    fileReader.readAsArrayBuffer(file);
}

async function renderPage() {
    if (!AppState.pdfInstance || AppState.isRendering) return;

    AppState.isRendering = true;
    DOM.viewportSpinner.classList.remove('hidden');
    updateNavButtons();

    try {
        const page = await AppState.pdfInstance.getPage(AppState.currentPage);
        const context = DOM.pdfPrimaryCanvas.getContext('2d');
        const viewport = page.getViewport({ scale: 1.5 }); // Crisp resolution

        DOM.pdfPrimaryCanvas.height = viewport.height;
        DOM.pdfPrimaryCanvas.width = viewport.width;

        await page.render({
            canvasContext: context,
            viewport: viewport
        }).promise;
        
        DOM.uiCurrentPage.textContent = AppState.currentPage;

        await extractText(page);
    } catch (error) {
        console.error('Rendering error:', error);
        showError('Error rendering this page visually.');
    } finally {
        AppState.isRendering = false;
        DOM.viewportSpinner.classList.add('hidden');
        updateNavButtons();
    }
}

async function extractText(page) {
    const pageNum = AppState.currentPage;

    if (AppState.textCacheMap.has(pageNum)) {
        updateTerminalText(AppState.textCacheMap.get(pageNum));
        return;
    }

    try {
        const textContent = await page.getTextContent();
        const extractedStr = textContent.items
            .map(item => item.str)
            .join(' ')
            .replace(/\s+/g, ' ') // Clean up extra spaces
            .trim();

        if (extractedStr.length > 0) {
            AppState.textCacheMap.set(pageNum, extractedStr);
            updateTerminalText(extractedStr);
        } else {
            const emptyNotice = '[This page contains only images or scanned documents without text data.]';
            AppState.textCacheMap.set(pageNum, emptyNotice);
            updateTerminalText(emptyNotice);
        }
    } catch (err) {
        console.error('Text extraction error:', err);
        updateTerminalText('[Failed to extract text from this page.]');
    }
}

function updateTerminalText(text) {
    DOM.terminalTextView.textContent = text;
    // Disable play button if text is an error/empty notice (starts with brackets)
    DOM.audioPlayBtn.disabled = (!text || text.startsWith('['));
}

async function adjustPageNavigation(direction) {
    const targetPage = AppState.currentPage + direction;
    if (targetPage < 1 || targetPage > AppState.totalPages || AppState.isRendering) {
        return;
    }
    stopPlayback(); // Stop reading current page
    AppState.currentPage = targetPage;
    await renderPage();
    
    // Auto-read next page
    setTimeout(() => { triggerPlayback(); }, 400);
}

function updateNavButtons() {
    const isActive = (AppState.pdfInstance !== null && !AppState.isRendering);
    DOM.prevPageTrigger.disabled = !isActive || AppState.currentPage <= 1;
    DOM.nextPageTrigger.disabled = !isActive || AppState.currentPage >= AppState.totalPages;
}

function triggerPlayback() {
    if (!AppState.speechSynthesis) return;

    // Resume if paused
    if (AppState.isSpeechPaused) {
        AppState.speechSynthesis.resume();
        AppState.isSpeechPaused = false;
        DOM.terminalFeedPanel.classList.add('speaking-active');
        DOM.audioPlayBtn.disabled = true;
        DOM.audioPauseBtn.disabled = false;
        return;
    }

    stopPlayback(); // Reset current speech

    const textToRead = AppState.textCacheMap.get(AppState.currentPage);
    if (!textToRead || textToRead.startsWith('[')) return; // Don't read warnings

    AppState.activeUtterance = new SpeechSynthesisUtterance(textToRead);
    
    const selectedVoiceName = DOM.voiceEngineSelect.value;
    const selectedVoice = AppState.speechSynthesis.getVoices().find(v => v.name === selectedVoiceName);
    if (selectedVoice) {
        AppState.activeUtterance.voice = selectedVoice;
    }

    AppState.activeUtterance.rate = parseFloat(DOM.narratorSpeedSlider.value);

    AppState.activeUtterance.onstart = () => {
        DOM.terminalFeedPanel.classList.add('speaking-active');
        DOM.audioPlayBtn.disabled = true;
        DOM.audioPauseBtn.disabled = false;
        DOM.audioStopBtn.disabled = false;
    };

    AppState.activeUtterance.onend = resetAudioControls;
    AppState.activeUtterance.onerror = resetAudioControls;

    AppState.speechSynthesis.speak(AppState.activeUtterance);
}

function pausePlayback() {
    if (AppState.speechSynthesis && AppState.speechSynthesis.speaking && !AppState.isSpeechPaused) {
        AppState.speechSynthesis.pause();
        AppState.isSpeechPaused = true;
        DOM.terminalFeedPanel.classList.remove('speaking-active');
        DOM.audioPlayBtn.disabled = false;
        DOM.audioPauseBtn.disabled = true;
    }
}

function stopPlayback() {
    if (AppState.speechSynthesis) {
        AppState.speechSynthesis.cancel();
    }
    resetAudioControls();
}

function resetAudioControls() {
    AppState.isSpeechPaused = false;
    DOM.terminalFeedPanel.classList.remove('speaking-active');
    DOM.audioPauseBtn.disabled = true;
    DOM.audioStopBtn.disabled = true;

    const currentText = AppState.textCacheMap.get(AppState.currentPage);
    DOM.audioPlayBtn.disabled = !currentText || currentText.startsWith('[');
}

function showError(message) {
    DOM.runtimeErrorLogger.textContent = message;
    DOM.runtimeErrorLogger.classList.remove('hidden');
}

function hideError() {
    DOM.runtimeErrorLogger.textContent = '';
    DOM.runtimeErrorLogger.classList.add('hidden');
}