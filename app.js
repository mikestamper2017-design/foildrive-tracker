document.addEventListener('DOMContentLoaded', () => {
    let state = {
        map: null,
        fullTrack: [],
        fullSpeeds: [],
        waveRuns: [],
        waveTracks: [],
        waveSpeeds: [],
        longestTrack: [],
        fastestTrack: { speed: 0 },
        currentData: null,
        outboundLeg: [],
        inboundLeg: []
    };

    let replayState = {
        frameId: null,
        marker: null,
        trail: null,
        coords: [],
        speeds: [],
        index: 0,
        playing: false
    };

    function getEl(id) { return document.getElementById(id); }

    function showStatusError(msg) {
        const banner = getEl('sharedBanner');
        const textEl = getEl('sharedBannerText');
        if (banner && textEl) {
            banner.style.background = '#dc2626';
            textEl.textContent = msg;
            banner.style.display = 'flex';
        } else {
            alert(msg);
        }
    }

    function clearStatusBanner() {
        const banner = getEl('sharedBanner');
        if (banner) {
            banner.style.display = 'none';
            banner.style.background = '';
        }
    }

    // --- STORAGE COMPACTION & AUTO-TRIM ---
    function compactSessionForStorage(data) {
        return {
            displayName: data.displayName,
            dateStr: data.dateStr,
            flightTime: data.flightTime,
            motorTime: data.motorTime,
            totalSessionTime: data.totalSessionTime,
            maxSpeed: data.maxSpeed,
            lats: (data.lats || []).map(v => Number(Number(v).toFixed(5))),
            lons: (data.lons || []).map(v => Number(Number(v).toFixed(5))),
            speeds: (data.speeds || []).map(v => Number(Number(v).toFixed(1))),
            gear: data.gear || { location: '', drive: '', foil: '', wing: '' }
        };
    }

    function saveSessionSafely(key, data) {
        const serialized = JSON.stringify(compactSessionForStorage(data));
        try {
            localStorage.setItem(key, serialized);
            return;
        } catch (err) {
            const isQuota = err && (
                err.name === 'QuotaExceededError' ||
                err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
                err.code === 22 ||
                err.code === 1014
            );
            if (!isQuota) throw err;

            const oldKeys = Object.keys(localStorage)
                .filter(k => k.startsWith('Swellpath_') && k !== key)
                .sort();

            for (const oldKey of oldKeys) {
                localStorage.removeItem(oldKey);
                try {
                    localStorage.setItem(key, serialized);
                    return;
                } catch (_) {
                    // Continue removing oldest sessions until space frees up
                }
            }

            throw new Error('Device browser storage is full even after clearing old sessions.');
        }
    }

    // --- INITIALIZATION ---
    populateSavedSessions();
    checkUrlForSharedSession();

    getEl('loadSessionBtn')?.addEventListener('click', () => {
        const key = getEl('savedSessions')?.value;
        if (key) {
            clearStatusBanner();
            loadSession(key);
        }
    });

    getEl('toggleWaveOnly')?.addEventListener('change', () => {
        if (state.currentData) {
            stopTrackAnimation();
            renderMap();
        }
    });

    // Save gear changes automatically to active session
    ['locationInput', 'gearFoilDrive', 'gearFoil', 'gearWing'].forEach(id => {
        getEl(id)?.addEventListener('input', () => {
            if (state.currentData) {
                state.currentData.gear = {
                    location: getEl('locationInput')?.value || '',
                    drive: getEl('gearFoilDrive')?.value || '',
                    foil: getEl('gearFoil')?.value || '',
                    wing: getEl('gearWing')?.value || ''
                };
                const activeKey = getEl('savedSessions')?.value;
                if (activeKey) {
                    try {
                        saveSessionSafely(activeKey, state.currentData);
                    } catch (err) {
                        console.warn('Could not persist gear update:', err);
                    }
                }
            }
        });
    });

    // --- INTERACTIVE SESSION LINK SHARING ---
    getEl('copyLinkBtn')?.addEventListener('click', async () => {
        if (!state.currentData) return;
        if (typeof LZString === 'undefined') {
            showStatusError('Link compressor did not load. Check your connection and try again.');
            return;
        }

        const shareUrl = buildShareableUrl(state.currentData);
        const btn = getEl('copyLinkBtn');

        try {
            if (navigator.share && /iPhone|iPad|Android/i.test(navigator.userAgent)) {
                await navigator.share({
                    title: `Swellpath Session • ${state.currentData.gear?.location || state.currentData.displayName}`,
                    text: `Check out my hydrofoil session (${getEl('longestWave')?.textContent} longest wave, ${getEl('maxSpeed')?.textContent} max speed):`,
                    url: shareUrl
                });
            } else {
                await navigator.clipboard.writeText(shareUrl);
                btn.textContent = '✓ Link Copied to Clipboard!';
                btn.classList.add('copied-state');
                setTimeout(() => {
                    btn.textContent = '🔗 Copy Interactive Link';
                    btn.classList.remove('copied-state');
                }, 2500);
            }
        } catch (err) {
            try {
                await navigator.clipboard.writeText(shareUrl);
                btn.textContent = '✓ Link Copied!';
                btn.classList.add('copied-state');
                setTimeout(() => {
                    btn.textContent = '🔗 Copy Interactive Link';
                    btn.classList.remove('copied-state');
                }, 2500);
            } catch (e) {
                prompt('Copy this interactive session link:', shareUrl);
            }
        }
    });

    function buildShareableUrl(data) {
        const compactLats = [];
        const compactLons = [];
        const compactSpeeds = [];

        for (let i = 0; i < data.lats.length; i++) {
            const spd = data.speeds[i - 1] || 0;
            const isWavePoint = spd >= 16.5;
            if (isWavePoint || i % 4 === 0 || i === data.lats.length - 1) {
                compactLats.push(Number(data.lats[i].toFixed(5)));
                compactLons.push(Number(data.lons[i].toFixed(5)));
                compactSpeeds.push(Number(spd.toFixed(1)));
            }
        }

        const payload = {
            v: 1,
            n: data.displayName,
            d: data.dateStr,
            ft: data.flightTime,
            mt: data.motorTime,
            tt: data.totalSessionTime,
            ms: data.maxSpeed,
            g: {
                l: getEl('locationInput')?.value || data.gear?.location || '',
                dr: getEl('gearFoilDrive')?.value || data.gear?.drive || '',
                f: getEl('gearFoil')?.value || data.gear?.foil || '',
                w: getEl('gearWing')?.value || data.gear?.wing || ''
            },
            la: compactLats,
            lo: compactLons,
            sp: compactSpeeds
        };

        const compressed = LZString.compressToEncodedURIComponent(JSON.stringify(payload));
        const baseUrl = window.location.origin + window.location.pathname;
        return `${baseUrl}#s=${compressed}`;
    }

    function checkUrlForSharedSession() {
        if (typeof LZString === 'undefined') return;
        const hash = window.location.hash;
        if (!hash || !hash.startsWith('#s=')) return;

        try {
            const encoded = hash.slice(3);
            const jsonStr = LZString.decompressFromEncodedURIComponent(encoded);
            if (!jsonStr) return;

            const p = JSON.parse(jsonStr);
            const reconstructed = {
                displayName: `[Shared] ${p.n || 'Session'}`,
                dateStr: p.d || '',
                flightTime: p.ft || 0,
                motorTime: p.mt || 0,
                totalSessionTime: p.tt || 0,
                maxSpeed: p.ms || '0.0',
                lats: p.la || [],
                lons: p.lo || [],
                speeds: (p.sp || []).slice(1),
                times: [],
                gear: {
                    location: p.g?.l || '',
                    drive: p.g?.dr || '',
                    foil: p.g?.f || '',
                    wing: p.g?.w || ''
                }
            };

            const key = `Swellpath_Shared_${Date.now()}`;
            saveSessionSafely(key, reconstructed);
            populateSavedSessions();
            const sel = getEl('savedSessions');
            if (sel) sel.value = key;
            loadSession(key);

            const banner = getEl('sharedBanner');
            const bannerText = getEl('sharedBannerText');
            if (banner && bannerText) {
                banner.style.background = '';
                const locLabel = reconstructed.gear.location ? ` • ${reconstructed.gear.location}` : '';
                bannerText.textContent = `Shared Session (${reconstructed.dateStr}${locLabel})`;
                banner.style.display = 'flex';
            }

            history.replaceState(null, '', window.location.pathname + window.location.search);
        } catch (err) {
            console.error('Failed to decode shared session link:', err);
        }
    }

    // --- FILE UPLOAD ---
    const dropZone = getEl('dropZone');
    const fileInput = getEl('fileInput');

    dropZone?.addEventListener('click', () => fileInput?.click());
    dropZone?.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('drag-over');
    });
    dropZone?.addEventListener('dragleave', () => {
        dropZone.classList.remove('drag-over');
    });
    dropZone?.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
        if (e.dataTransfer?.files?.length) handleFileUpload(e.dataTransfer.files[0]);
    });
    fileInput?.addEventListener('change', (e) => {
        if (e.target?.files?.length) handleFileUpload(e.target.files[0]);
    });

    function handleFileUpload(file) {
        if (!file) return;
        const reader = new FileReader();
        reader.onerror = () => showStatusError('Could not read that file from device storage.');
        reader.onload = (ev) => {
            try {
                clearStatusBanner();

                const gear = {
                    location: getEl('locationInput')?.value || '',
                    drive: getEl('gearFoilDrive')?.value || '',
                    foil: getEl('gearFoil')?.value || '',
                    wing: getEl('gearWing')?.value || ''
                };

                const key = parseGPX(ev.target.result, file.name, gear);
                if (!key) {
                    showStatusError(`No GPS trackpoints found in "${file.name}".`);
                    return;
                }

                populateSavedSessions();
                const sel = getEl('savedSessions');
                if (sel) sel.value = key;
                loadSession(key);
            } catch (err) {
                console.error('File parse error:', err);
                showStatusError(`Error reading "${file.name}": ${err.message}`);
            } finally {
                if (fileInput) fileInput.value = '';
            }
        };
        reader.readAsText(file);
    }

    // --- CORE LOGIC ---
    function parseGPX(xmlString, fileName, gear) {
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(xmlString, 'text/xml');
        if (xmlDoc.getElementsByTagName('parsererror').length > 0) {
            throw new Error('Invalid XML format in file.');
        }

        let lats = [], lons = [], times = [], rawSpeeds = [], calibratedSpeeds = [];

        let nodes = xmlDoc.getElementsByTagName('trkpt');
        if (!nodes.length) nodes = xmlDoc.getElementsByTagName('Trackpoint');
        if (!nodes.length) nodes = xmlDoc.getElementsByTagName('rtept');

        for (let i = 0; i < nodes.length; i++) {
            const lat = nodes[i].getAttribute('lat') || nodes[i].getElementsByTagName('LatitudeDegrees')[0]?.textContent;
            const lon = nodes[i].getAttribute('lon') || nodes[i].getElementsByTagName('LongitudeDegrees')[0]?.textContent;
            const parsedLat = parseFloat(lat);
            const parsedLon = parseFloat(lon);

            if (!Number.isNaN(parsedLat) && !Number.isNaN(parsedLon)) {
                lats.push(parsedLat);
                lons.push(parsedLon);
                const t = nodes[i].getElementsByTagName('time')[0] || nodes[i].getElementsByTagName('Time')[0];
                const parsedTime = t ? new Date(t.textContent).getTime() : 0;
                times.push(Number.isNaN(parsedTime) ? 0 : parsedTime);
            }
        }

        if (lats.length < 2) return null;

        for (let i = 1; i < lats.length; i++) {
            const d = calculateDistance(lats[i - 1], lons[i - 1], lats[i], lons[i]);
            const diff = (times[i] > 0 && times[i - 1] > 0) ? (times[i] - times[i - 1]) / 1000 : 1;
            rawSpeeds.push(diff > 0 ? (d / diff) * 3.6 : 0);
        }

        let motorSec = 0, flightSec = 0;
        for (let i = 0; i < rawSpeeds.length; i++) {
            const window = rawSpeeds.slice(Math.max(0, i - 2), i + 3).filter(n => !Number.isNaN(n));
            const median = window.length ? [...window].sort((a, b) => a - b)[Math.floor(window.length / 2)] : 0;
            const finalSpeed = median * 0.92;
            calibratedSpeeds.push(finalSpeed);

            const timeDiff = (times[i + 1] > 0 && times[i] > 0) ? (times[i + 1] - times[i]) / 1000 : 1;
            if (timeDiff > 0 && timeDiff < 30) {
                if (finalSpeed > 2.0) motorSec += timeDiff;
                if (finalSpeed >= 16.5) flightSec += timeDiff;
            }
        }

        const validTimes = times.filter(t => t > 0);
        const totalSessionTime = validTimes.length >= 2
            ? Math.round((validTimes[validTimes.length - 1] - validTimes[0]) / 60000)
            : 0;
        const firstDate = validTimes.length ? new Date(validTimes[0]) : new Date();
        const maxSpd = calibratedSpeeds.length ? Math.max(...calibratedSpeeds).toFixed(1) : '0.0';

        const data = {
            displayName: fileName.replace(/\.(gpx|tcx)$/i, ''),
            dateStr: firstDate.toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }),
            flightTime: Math.round(flightSec / 60),
            motorTime: Math.round(motorSec / 60),
            totalSessionTime: totalSessionTime,
            maxSpeed: maxSpd,
            lats,
            lons,
            speeds: calibratedSpeeds,
            times,
            gear
        };

        const key = `Swellpath_${Date.now()}`;
        saveSessionSafely(key, data);
        return key;
    }

    function smoothCoords(lats, lons) {
        return lats.map((lat, i) => {
            if (i === 0 || i === lats.length - 1) return [lat, lons[i]];
            const avgLat = (lats[i - 1] + lat + lats[i + 1]) / 3;
            const avgLon = (lons[i - 1] + lons[i] + lons[i + 1]) / 3;
            return [avgLat, avgLon];
        });
    }

    function processApexLegs(data) {
        state.fullTrack = smoothCoords(data.lats, data.lons);
        state.fullSpeeds = [0, ...data.speeds];
        state.longestTrack = [];
        state.fastestTrack = { speed: 0 };
        state.waveRuns = [];
        state.waveTracks = [];
        state.waveSpeeds = [];

        if (state.fullTrack.length === 0) return;

        const startPoint = state.fullTrack[0];
        let maxDist = 0;
        let apexIndex = 0;
        state.fullTrack.forEach((pt, index) => {
            const dist = calculateDistance(startPoint[0], startPoint[1], pt[0], pt[1]);
            if (dist > maxDist) {
                maxDist = dist;
                apexIndex = index;
            }
        });

        state.outboundLeg = state.fullTrack.slice(0, apexIndex + 1);
        state.inboundLeg = state.fullTrack.slice(apexIndex);

        let totalD = 0;
        const rawRuns = [];
        let currentRun = [];
        let missCount = 0;
        const SPEED_THRESHOLD = 16.5;
        const MAX_MISSES = 2;
        const MIN_WAVE_METERS = 25;

        for (let i = 1; i < state.fullTrack.length; i++) {
            totalD += calculateDistance(
                state.fullTrack[i - 1][0], state.fullTrack[i - 1][1],
                state.fullTrack[i][0], state.fullTrack[i][1]
            );

            const spd = data.speeds[i - 1] || 0;

            if (spd >= SPEED_THRESHOLD) {
                if (missCount > 0 && currentRun.length > 0) {
                    for (let g = i - missCount; g < i; g++) {
                        currentRun.push({ coord: state.fullTrack[g], speed: data.speeds[g - 1] || 0 });
                    }
                }
                missCount = 0;
                currentRun.push({ coord: state.fullTrack[i], speed: spd });
            } else if (currentRun.length > 0) {
                missCount++;
                if (missCount > MAX_MISSES) {
                    rawRuns.push(currentRun);
                    currentRun = [];
                    missCount = 0;
                }
            }
        }
        if (currentRun.length > 0) rawRuns.push(currentRun);

        let longestM = 0;

        rawRuns.forEach(run => {
            let rd = 0, maxS = 0;
            for (let j = 1; j < run.length; j++) {
                rd += calculateDistance(
                    run[j - 1].coord[0], run[j - 1].coord[1],
                    run[j].coord[0], run[j].coord[1]
                );
                maxS = Math.max(maxS, run[j].speed);
            }

            if (rd < MIN_WAVE_METERS) return;

            state.waveRuns.push({ points: run, distance: rd, maxSpeed: maxS });

            if (rd > longestM) {
                longestM = rd;
                state.longestTrack = run.map(p => p.coord);
            }
            if (maxS > state.fastestTrack.speed) {
                state.fastestTrack.speed = maxS;
            }

            run.forEach(p => {
                state.waveTracks.push(p.coord);
                state.waveSpeeds.push(p.speed);
            });
        });

        getEl('waveCount').textContent = state.waveRuns.length;
        getEl('longestWave').textContent = `${Math.round(longestM)} m`;
        getEl('fastestWave').textContent = `${state.fastestTrack.speed.toFixed(1)} km/h`;
        getEl('totalDistance').textContent = `${(totalD / 1000).toFixed(2)} km`;
        getEl('maxSpeed').textContent = `${data.maxSpeed} km/h`;
    }

    function loadSession(key) {
        const raw = localStorage.getItem(key);
        if (!raw) return;
        const data = JSON.parse(raw);
        if (!data || !Array.isArray(data.lats) || data.lats.length < 2) return;

        stopTrackAnimation();
        state.currentData = data;

        getEl('flightTime').textContent = `${data.flightTime} min`;
        getEl('motorTime').textContent = `${data.motorTime} min`;
        getEl('sessionTime').textContent = `${data.totalSessionTime} min`;
        getEl('maxSpeed').textContent = `${data.maxSpeed} km/h`;

        if (data.gear) {
            getEl('locationInput').value = data.gear.location || '';
            getEl('gearFoilDrive').value = data.gear.drive || '';
            getEl('gearFoil').value = data.gear.foil || '';
            getEl('gearWing').value = data.gear.wing || '';
        }

        processApexLegs(data);
        renderMap();

        const d = getEl('dashboard');
        if (d) {
            d.classList.remove('dashboard-hidden');
            d.style.display = 'grid';
        }
    }

    function renderMap() {
        if (!state.fullTrack.length) return;
        stopTrackAnimation();
        if (state.map) state.map.remove();

        state.map = L.map('mapContainer').setView(state.fullTrack[0], 14);

        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; OpenStreetMap contributors',
            maxZoom: 19
        }).addTo(state.map);

        const showOnlyWaves = getEl('toggleWaveOnly')?.checked;

        if (!showOnlyWaves) {
            if (state.outboundLeg.length > 1) {
                L.polyline(state.outboundLeg, { color: '#64748b', weight: 2.5, opacity: 0.55 }).addTo(state.map);
            }
            if (state.inboundLeg.length > 1) {
                L.polyline(state.inboundLeg, { color: '#94a3b8', weight: 2.5, opacity: 0.55, dashArray: '4, 6' }).addTo(state.map);
            }
        }

        state.waveRuns.forEach((waveObj, idx) => {
            const coords = waveObj.points.map(p => p.coord);
            const poly = L.polyline(coords, {
                color: '#0284c7',
                weight: 4.5,
                opacity: 0.88
            }).addTo(state.map);

            poly.bindPopup(`
                <strong>Wave #${idx + 1}</strong><br>
                Distance: ${Math.round(waveObj.distance)} m<br>
                Top Speed: ${waveObj.maxSpeed.toFixed(1)} km/h
            `);
        });

        if (state.longestTrack.length > 1) {
            L.polyline(state.longestTrack, {
                color: '#d97706',
                weight: 6.5,
                opacity: 1
            }).addTo(state.map);
        }

        const boundsTrack = (showOnlyWaves && state.waveTracks.length > 1)
            ? state.waveTracks
            : state.fullTrack;

        if (boundsTrack.length > 1) {
            state.map.fitBounds(L.latLngBounds(boundsTrack), { padding: [24, 24] });
        }

        setTimeout(() => {
            if (state.map) state.map.invalidateSize();
        }, 100);
    }

    // --- SPEED-SCALED TRACK REPLAY ANIMATION ---
    function getReplayDataset() {
        const showOnlyWaves = getEl('toggleWaveOnly')?.checked;
        if (showOnlyWaves && state.waveTracks.length > 1) {
            return { coords: state.waveTracks, speeds: state.waveSpeeds };
        }
        return { coords: state.fullTrack, speeds: state.fullSpeeds };
    }

    function stopTrackAnimation() {
        replayState.playing = false;
        if (replayState.frameId) {
            cancelAnimationFrame(replayState.frameId);
            replayState.frameId = null;
        }
        if (replayState.marker && state.map) state.map.removeLayer(replayState.marker);
        if (replayState.trail && state.map) state.map.removeLayer(replayState.trail);
        replayState.marker = null;
        replayState.trail = null;
        replayState.index = 0;

        const btn = getEl('replayBtn');
        if (btn) {
            btn.textContent = '▶ Replay Track';
            btn.classList.remove('replay-active');
        }
        const hud = getEl('replayHud');
        if (hud) hud.style.display = 'none';
    }

    function runReplayLoop() {
        const btn = getEl('replayBtn');
        const hud = getEl('replayHud');
        const speedValEl = getEl('replaySpeedVal');

        if (btn) {
            btn.textContent = '⏸ Pause Replay';
            btn.classList.add('replay-active');
        }
        if (hud) hud.style.display = 'block';

        let lastStepTime = performance.now();

        function tick(timestamp) {
            if (!replayState.playing) return;

            const currentSpeed = replayState.speeds[replayState.index] || 10;
            const dynamicDelay = Math.max(14, Math.min(65, 650 / Math.max(currentSpeed, 6)));

            if (timestamp - lastStepTime >= dynamicDelay) {
                lastStepTime = timestamp;
                replayState.index++;

                if (replayState.index >= replayState.coords.length) {
                    replayState.index = 0;
                    replayState.trail.setLatLngs([replayState.coords[0]]);
                    replayState.marker.setLatLng(replayState.coords[0]);
                } else {
                    const pt = replayState.coords[replayState.index];
                    replayState.trail.addLatLng(pt);
                    replayState.marker.setLatLng(pt);
                }

                if (speedValEl) {
                    const liveSpd = replayState.speeds[replayState.index] || 0;
                    speedValEl.textContent = `${liveSpd.toFixed(1)} km/h`;
                }
            }

            replayState.frameId = requestAnimationFrame(tick);
        }

        replayState.frameId = requestAnimationFrame(tick);
    }

    function startTrackAnimation() {
        const dataset = getReplayDataset();
        if (!state.map || dataset.coords.length < 2) return;

        if (replayState.marker && state.map) state.map.removeLayer(replayState.marker);
        if (replayState.trail && state.map) state.map.removeLayer(replayState.trail);

        replayState.coords = dataset.coords;
        replayState.speeds = dataset.speeds;
        replayState.index = 0;
        replayState.playing = true;

        replayState.trail = L.polyline([dataset.coords[0]], {
            color: '#06b6d4',
            weight: 5,
            opacity: 0.95
        }).addTo(state.map);

        replayState.marker = L.circleMarker(dataset.coords[0], {
            radius: 8,
            fillColor: '#f59e0b',
            color: '#ffffff',
            weight: 2.5,
            opacity: 1,
            fillOpacity: 1
        }).addTo(state.map);

        runReplayLoop();
    }

    getEl('replayBtn')?.addEventListener('click', () => {
        if (!state.currentData) return;

        if (replayState.playing) {
            replayState.playing = false;
            if (replayState.frameId) cancelAnimationFrame(replayState.frameId);
            const btn = getEl('replayBtn');
            if (btn) btn.textContent = '▶ Resume Replay';
        } else if (replayState.coords.length > 0 && replayState.index > 0 && replayState.index < replayState.coords.length) {
            replayState.playing = true;
            runReplayLoop();
        } else {
            startTrackAnimation();
        }
    });

    // --- BADGE (Bright Marine Theme) ---
    getEl('closeShareModal')?.addEventListener('click', () => {
        getEl('shareModal').style.display = 'none';
    });

    getEl('shareBtn')?.addEventListener('click', function () {
        if (!state.currentData) return;
        const canvas = document.createElement('canvas');
        canvas.width = 1080;
        canvas.height = 1350;
        const ctx = canvas.getContext('2d');
        const data = state.currentData;

        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(0, 0, 1080, 1350);

        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 72px -apple-system, sans-serif';
        ctx.fillText('SWELLPATH', 80, 120);
        ctx.fillStyle = '#64748b';
        ctx.font = 'bold 32px -apple-system, sans-serif';
        const loc = getEl('locationInput')?.value || 'LOCAL SESSION';
        ctx.fillText(`${loc.toUpperCase()} • ${data.dateStr}`, 80, 180);

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(80, 220, 920, 320);
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 2;
        ctx.strokeRect(80, 220, 920, 320);

        const minLat = Math.min(...data.lats), maxLat = Math.max(...data.lats);
        const minLon = Math.min(...data.lons), maxLon = Math.max(...data.lons);

        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = 3;
        ctx.beginPath();
        data.lats.forEach((lat, i) => {
            const x = ((data.lons[i] - minLon) / (maxLon - minLon || 1)) * 800 + 140;
            const y = 500 - ((lat - minLat) / (maxLat - minLat || 1)) * 240;
            i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        });
        ctx.stroke();

        if (state.longestTrack.length > 0) {
            ctx.strokeStyle = '#0284c7';
            ctx.lineWidth = 7;
            ctx.beginPath();
            state.longestTrack.forEach((coord, i) => {
                const x = ((coord[1] - minLon) / (maxLon - minLon || 1)) * 800 + 140;
                const y = 500 - ((coord[0] - minLat) / (maxLat - minLat || 1)) * 240;
                i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
            });
            ctx.stroke();
        }

        const drawStatCard = (label, val, x, y) => {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(x, y, 440, 110);
            ctx.strokeStyle = '#e2e8f0';
            ctx.lineWidth = 2;
            ctx.strokeRect(x, y, 440, 110);

            ctx.fillStyle = '#64748b';
            ctx.font = 'bold 20px -apple-system, sans-serif';
            ctx.fillText(label, x + 24, y + 36);
            ctx.fillStyle = '#0f172a';
            ctx.font = 'bold 42px -apple-system, sans-serif';
            ctx.fillText(val, x + 24, y + 86);
        };

        drawStatCard('LONGEST WAVE', getEl('longestWave').textContent, 80, 580);
        drawStatCard('FASTEST WAVE', getEl('fastestWave').textContent, 560, 580);
        drawStatCard('MAX SPEED', getEl('maxSpeed').textContent, 80, 710);
        drawStatCard('TOTAL DISTANCE', getEl('totalDistance').textContent, 560, 710);
        drawStatCard('SESSION TIME', `${data.totalSessionTime} min`, 80, 840);
        drawStatCard('WAVE COUNT', getEl('waveCount').textContent, 560, 840);
        drawStatCard('FLIGHT TIME', `${data.flightTime} min`, 80, 970);
        drawStatCard('MOTOR TIME', `${data.motorTime} min`, 560, 970);

        ctx.fillStyle = '#0f172a';
        ctx.fillRect(0, 1110, 1080, 240);
        ctx.fillStyle = '#06b6d4';
        ctx.font = 'bold 24px -apple-system, sans-serif';
        ctx.fillText('GEAR & SETUP', 80, 1160);
        ctx.fillStyle = '#ffffff';
        ctx.font = '28px -apple-system, sans-serif';
        ctx.fillText(`Drive: ${getEl('gearFoilDrive')?.value || 'None'}`, 80, 1210);
        ctx.fillText(`Foil: ${getEl('gearFoil')?.value || 'Standard'}`, 80, 1255);
        ctx.fillText(`Wing: ${getEl('gearWing')?.value || 'Standard'}`, 80, 1300);

        const imageContainer = getEl('imageContainer');
        imageContainer.innerHTML = '';
        const img = new Image();
        img.src = canvas.toDataURL('image/png');
        img.style.width = '100%';
        img.style.borderRadius = '12px';
        imageContainer.appendChild(img);
        getEl('shareModal').style.display = 'flex';
    });

    function calculateDistance(lat1, lon1, lat2, lon2) {
        const R = 6371000;
        const φ1 = lat1 * Math.PI / 180, φ2 = lat2 * Math.PI / 180;
        const Δφ = (lat2 - lat1) * Math.PI / 180, Δλ = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
        return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    }

    function populateSavedSessions() {
        const sel = getEl('savedSessions');
        if (!sel) return;
        sel.innerHTML = '<option value="">-- Saved Sessions --</option>';
        Object.keys(localStorage)
            .filter(k => k.startsWith('Swellpath_'))
            .sort()
            .reverse()
            .forEach(k => {
                try {
                    const rawData = JSON.parse(localStorage.getItem(k));
                    if (!rawData) return;
                    const opt = document.createElement('option');
                    opt.value = k;
                    opt.textContent = `${rawData.displayName || k.replace('Swellpath_', '')} (${rawData.dateStr || ''})`;
                    sel.appendChild(opt);
                } catch (e) {
                    console.warn('Skipping corrupt session entry:', k);
                }
            });
    }
});
