document.addEventListener('DOMContentLoaded', () => {
    let state = {
        map: null,
        fullTrack: [],
        fullSpeeds: [],
        waveRuns: [],       // Array of individual run arrays [{coord, speed}, ...]
        waveTracks: [],     // Flat list of wave coordinates for replay
        waveSpeeds: [],     // Matching speeds for wave replay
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

    // --- INITIALIZATION ---
    populateSavedSessions();

    getEl('loadSessionBtn')?.addEventListener('click', () => {
        const key = getEl('savedSessions').value;
        if (key) loadSession(key);
    });

    getEl('toggleWaveOnly')?.addEventListener('change', () => {
        if (state.currentData) {
            stopTrackAnimation();
            renderMap();
        }
    });

    getEl('lockHeadingBtn')?.addEventListener('click', () => {
        if (state.fullTrack.length > 3 && state.currentData) {
            stopTrackAnimation();
            processApexLegs(state.currentData);
            renderMap();
            getEl('lockHeadingBtn').textContent = 'Apex Legs Recalculated';
            setTimeout(() => {
                getEl('lockHeadingBtn').textContent = 'Auto-Detect Outbound/Inbound';
            }, 2500);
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
                const activeKey = getEl('savedSessions').value;
                if (activeKey) localStorage.setItem(activeKey, JSON.stringify(state.currentData));
            }
        });
    });

    // --- FILE UPLOAD ---
    const dropZone = getEl('dropZone');
    const fileInput = getEl('fileInput');

    dropZone?.addEventListener('click', () => fileInput.click());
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
        if (e.dataTransfer.files.length) handleFileUpload(e.dataTransfer.files[0]);
    });
    fileInput?.addEventListener('change', (e) => {
        if (e.target.files.length) handleFileUpload(e.target.files[0]);
    });

    function handleFileUpload(file) {
        const reader = new FileReader();
        reader.onload = (ev) => {
            const gear = {
                location: getEl('locationInput')?.value || '',
                drive: getEl('gearFoilDrive')?.value || '',
                foil: getEl('gearFoil')?.value || '',
                wing: getEl('gearWing')?.value || ''
            };
            const key = parseGPX(ev.target.result, file.name, gear);
            if (key) {
                populateSavedSessions();
                getEl('savedSessions').value = key;
                loadSession(key);
            }
        };
        reader.readAsText(file);
    }

    // --- CORE LOGIC ---
    function parseGPX(xmlString, fileName, gear) {
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(xmlString, 'text/xml');
        let lats = [], lons = [], times = [], rawSpeeds = [], calibratedSpeeds = [];
        let nodes = xmlDoc.getElementsByTagName('trkpt').length > 0
            ? xmlDoc.getElementsByTagName('trkpt')
            : xmlDoc.getElementsByTagName('Trackpoint');

        for (let i = 0; i < nodes.length; i++) {
            let lat = nodes[i].getAttribute('lat') || nodes[i].getElementsByTagName('LatitudeDegrees')[0]?.textContent;
            let lon = nodes[i].getAttribute('lon') || nodes[i].getElementsByTagName('LongitudeDegrees')[0]?.textContent;
            if (lat && lon) {
                lats.push(parseFloat(lat));
                lons.push(parseFloat(lon));
                let t = nodes[i].getElementsByTagName('time')[0] || nodes[i].getElementsByTagName('Time')[0];
                times.push(t ? new Date(t.textContent).getTime() : 0);
            }
        }

        if (lats.length < 2) return null;

        for (let i = 1; i < lats.length; i++) {
            let d = calculateDistance(lats[i - 1], lons[i - 1], lats[i], lons[i]);
            let diff = (times[i] - times[i - 1]) / 1000;
            rawSpeeds.push(diff > 0 ? (d / diff) * 3.6 : 0);
        }

        let motorSec = 0, flightSec = 0;
        for (let i = 0; i < rawSpeeds.length; i++) {
            let window = rawSpeeds.slice(Math.max(0, i - 2), i + 3);
            let median = window.sort((a, b) => a - b)[Math.floor(window.length / 2)] || 0;
            let finalSpeed = median * 0.92;
            calibratedSpeeds.push(finalSpeed);
            let timeDiff = (times[i + 1] - times[i]) / 1000;
            if (timeDiff > 0 && timeDiff < 30) {
                if (finalSpeed > 2.0) motorSec += timeDiff;
                if (finalSpeed >= 16.5) flightSec += timeDiff;
            }
        }

        const totalSessionTime = Math.round((times[times.length - 1] - times[0]) / 60000);

        const data = {
            displayName: fileName.split('.')[0],
            dateStr: new Date(times[0]).toLocaleDateString('en-CA', { month: 'short', day: 'numeric' }),
            flightTime: Math.round(flightSec / 60),
            motorTime: Math.round(motorSec / 60),
            totalSessionTime: totalSessionTime,
            maxSpeed: Math.max(...calibratedSpeeds).toFixed(1),
            lats,
            lons,
            speeds: calibratedSpeeds,
            times,
            gear
        };

        let key = `Swellpath_${Date.now()}`;
        localStorage.setItem(key, JSON.stringify(data));
        return key;
    }

    // 3-point moving average to reduce raw GPS zig-zags
    function smoothCoords(lats, lons) {
        return lats.map((lat, i) => {
            if (i === 0 || i === lats.length - 1) return [lat, lons[i]];
            const avgLat = (lats[i - 1] + lat + lats[i + 1]) / 3;
            const avgLon = (lons[i - 1] + lons[i] + lons[i + 1]) / 3;
            return [avgLat, avgLon];
        });
    }

    // Apex-based leg detection + gap-tolerant wave run filtering
    function processApexLegs(data) {
        state.fullTrack = smoothCoords(data.lats, data.lons);
        state.fullSpeeds = [0, ...data.speeds];
        state.longestTrack = [];
        state.fastestTrack = { speed: 0 };
        state.waveRuns = [];
        state.waveTracks = [];
        state.waveSpeeds = [];

        if (state.fullTrack.length === 0) return;

        // 1. Find turnaround apex from launch point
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

        // 2. Detect wave runs with gap tolerance & minimum distance filter
        let totalD = 0;
        let rawRuns = [];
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

            // Discard short GPS noise spikes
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
        const data = JSON.parse(localStorage.getItem(key));
        if (!data) return;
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
        d.classList.remove('dashboard-hidden');
        d.style.display = 'grid';
    }

    function renderMap() {
        if (!state.fullTrack.length) return;
        stopTrackAnimation();
        if (state.map) state.map.remove();

        state.map = L.map('mapContainer').setView(state.fullTrack[0], 14);

        // Clean OpenStreetMap tiles (no API key watermarks)
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; OpenStreetMap contributors',
            maxZoom: 19
        }).addTo(state.map);

        const showOnlyWaves = getEl('toggleWaveOnly')?.checked;

        if (!showOnlyWaves) {
            L.polyline(state.outboundLeg, { color: '#64748b', weight: 2.5, opacity: 0.55 }).addTo(state.map);
            L.polyline(state.inboundLeg, { color: '#94a3b8', weight: 2.5, opacity: 0.55, dashArray: '4, 6' }).addTo(state.map);
        }

        // Draw each valid wave run individually so tapping inspects that specific wave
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

        // Highlight longest wave in gold
        if (state.longestTrack.length > 0) {
            L.polyline(state.longestTrack, {
                color: '#d97706',
                weight: 6.5,
                opacity: 1
            }).addTo(state.map);
        }

        const boundsTrack = (showOnlyWaves && state.waveTracks.length > 1)
            ? state.waveTracks
            : state.fullTrack;
        state.map.fitBounds(L.latLngBounds(boundsTrack), { padding: [24, 24] });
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
            // Faster rider speed = shorter delay between frames (14ms on fast waves up to 65ms when slow)
            const dynamicDelay = Math.max(14, Math.min(65, 650 / Math.max(currentSpeed, 6)));

            if (timestamp - lastStepTime >= dynamicDelay) {
                lastStepTime = timestamp;
                replayState.index++;

                if (replayState.index >= replayState.coords.length) {
                    // Loop cleanly back to start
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

        // 1. Background
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(0, 0, 1080, 1350);

        // 2. Header
        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 72px -apple-system, sans-serif';
        ctx.fillText('SWELLPATH', 80, 120);
        ctx.fillStyle = '#64748b';
        ctx.font = 'bold 32px -apple-system, sans-serif';
        const loc = getEl('locationInput')?.value || 'LOCAL SESSION';
        ctx.fillText(`${loc.toUpperCase()} • ${data.dateStr}`, 80, 180);

        // 3. Map Schematic Box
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

        // 4. Stats Grid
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

        // 5. Gear Details Strip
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
        Object.keys(localStorage).filter(k => k.startsWith('Swellpath_')).forEach(k => {
            let opt = document.createElement('option');
            opt.value = k;
            let rawData = JSON.parse(localStorage.getItem(k));
            opt.textContent = `${rawData.displayName || k.replace('Swellpath_', '')} (${rawData.dateStr || ''})`;
            sel.appendChild(opt);
        });
    }
});
