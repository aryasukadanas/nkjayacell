(function () {
    const body = document.body;
    if (!body) return;

    const wasInert = body.inert;
    const callbackPrefix = 'nkJayaSiteAccessCallback';
    const checkInterval = 60000;
    let requestNumber = 0;
    let requestInProgress = false;
    let initialCheckComplete = false;
    let nextCheckTimer = null;

    const style = document.createElement('style');
    style.textContent = `
        #nk-site-access-gate {
            position: fixed;
            inset: 0;
            z-index: 2147483647;
            display: grid;
            place-items: center;
            overflow-y: auto;
            padding: 24px;
            background: rgba(15, 23, 42, .96);
            color: #f8fafc;
            font-family: system-ui, sans-serif;
            text-align: center;
        }
        #nk-site-access-gate .gate-card {
            width: min(100%, 440px);
            padding: 28px 24px;
            border: 1px solid rgba(148, 163, 184, .24);
            border-radius: 24px;
            background: #111827;
            box-shadow: 0 24px 80px rgba(0, 0, 0, .35);
        }
        #nk-site-access-gate .gate-icon {
            display: grid;
            width: 52px;
            height: 52px;
            margin: 0 auto 16px;
            place-items: center;
            border-radius: 16px;
            background: rgba(245, 158, 11, .16);
            color: #fbbf24;
            font-size: 24px;
        }
        #nk-site-access-gate h1 { margin: 0 0 10px; font-size: 20px; font-weight: 800; }
        #nk-site-access-gate p { margin: 0; color: #cbd5e1; font-size: 14px; line-height: 1.65; white-space: pre-wrap; }
    `;
    document.head.appendChild(style);

    const gate = document.createElement('div');
    gate.id = 'nk-site-access-gate';
    gate.setAttribute('role', 'dialog');
    gate.setAttribute('aria-modal', 'true');
    gate.setAttribute('aria-labelledby', 'nk-site-access-title');
    gate.setAttribute('tabindex', '-1');
    gate.innerHTML = `
        <div class="gate-card">
            <div class="gate-icon" aria-hidden="true">&#9888;</div>
            <h1 id="nk-site-access-title">Memeriksa status layanan</h1>
            <p id="nk-site-access-message">Mohon tunggu sebentar.</p>
        </div>
    `;
    document.documentElement.appendChild(gate);
    body.inert = true;

    function bukaAkses() {
        gate.remove();
        body.inert = wasInert;
    }

    function tutupAkses(message) {
        document.getElementById('nk-site-access-title').textContent = 'Akses web ditutup sementara';
        document.getElementById('nk-site-access-message').textContent = message;
        if (!gate.isConnected) document.documentElement.appendChild(gate);
        body.inert = true;
        gate.focus();
    }

    function jadwalkanPemeriksaanBerikutnya() {
        clearTimeout(nextCheckTimer);
        nextCheckTimer = setTimeout(periksaAkses, checkInterval);
    }

    function periksaAkses() {
        if (requestInProgress) return;
        requestInProgress = true;
        requestNumber += 1;
        const callbackName = `${callbackPrefix}_${requestNumber}`;
        const scriptStatus = document.createElement('script');
        let selesai = false;
        let timeout;

        function selesaiMemeriksa(settings, error) {
            if (selesai) return;
            selesai = true;
            clearTimeout(timeout);
            delete window[callbackName];
            scriptStatus.remove();
            requestInProgress = false;

            if (settings) {
                initialCheckComplete = true;
                if (settings.enabled) bukaAkses();
                else tutupAkses(settings.message);
            } else {
                if (!initialCheckComplete) {
                    initialCheckComplete = true;
                    bukaAkses();
                }
                console.warn('Status akses web tidak dapat diperiksa.', error);
            }
            jadwalkanPemeriksaanBerikutnya();
        }

        window[callbackName] = settings => {
            if (!settings || typeof settings.enabled !== 'boolean' || typeof settings.message !== 'string') {
                selesaiMemeriksa(null, new Error('Respons status akses web tidak valid.'));
                return;
            }
            selesaiMemeriksa(settings);
        };
        scriptStatus.onerror = () => selesaiMemeriksa(null, new Error('Permintaan status akses web gagal.'));
        scriptStatus.onload = () => {
            if (!selesai) selesaiMemeriksa(null, new Error('Status akses web tidak memberikan respons.'));
        };

        try {
            const url = new URL(SCRIPT_URL);
            url.searchParams.set('action', 'siteAccess');
            url.searchParams.set('callback', callbackName);
            url.searchParams.set('_', String(Date.now()));
            scriptStatus.src = url.toString();
            timeout = setTimeout(
                () => selesaiMemeriksa(null, new Error('Pemeriksaan status akses web melewati batas waktu.')),
                10000
            );
            document.head.appendChild(scriptStatus);
        } catch (error) {
            selesaiMemeriksa(null, error);
        }
    }

    periksaAkses();
})();
