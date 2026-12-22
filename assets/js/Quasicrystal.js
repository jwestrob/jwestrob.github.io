import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

export class Quasicrystal {
    constructor(containerElement) {
        this.container = containerElement;
        this.worker = null;
        this.workerURL = null;

        this.params = {
            structure: "Icosahedral",
            radius: 13.0,
            perpWin: 1.5,
            speed: 0.25,
            phason: 0.0,
            useVertexColors: false,
            // Slicing Params
            sliceEnabled: false,
            sliceAxis: 'z', // x, y, or z
            slicePos: 0.0,
            sliceThickness: 1.0,
            autoScan: false
        };

        // Math Constants
        const PHI = (1 + Math.sqrt(5)) / 2;
        const N = Math.sqrt(2 + PHI);
        const v = (...xs) => xs.map(x => x / N);

        this.STRUCTURES = {
            Icosahedral: {
                dim: 6,
                P: v(1, PHI, 0, 1, -PHI, 0,
                     PHI, 0, 1, -PHI, 0, 1,
                     0, 1, PHI, 0, 1, -PHI),
                W: v(-PHI, 1, 0, -PHI, -1, 0,
                     0, -PHI, 1, 0, -PHI, -1,
                     1, 0, -PHI, -1, 0, -PHI)
            }
        };

        this.init();
    }

    init() {
        this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        this.renderer.setPixelRatio(window.devicePixelRatio);
        this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
        
        // CRITICAL: Enable clipping for the CT-Scan effect
        this.renderer.localClippingEnabled = true;
        
        this.container.appendChild(this.renderer.domElement);

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color(0x050505);

        const aspect = this.container.clientWidth / this.container.clientHeight;
        this.camera = new THREE.PerspectiveCamera(60, aspect, 0.01, 1000);
        this.updateCameraZoom();

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.autoRotate = true;
        this.controls.autoRotateSpeed = this.params.speed;

        // --- CLIPPING PLANES (The "Sandwich") ---
        // We define two planes facing each other to create a slice
        this.planeBottom = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
        this.planeTop = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
        this.clippingPlanes = [this.planeBottom, this.planeTop];

        // --- GEOMETRY ---
        this.geometry = new THREE.BufferGeometry();
        this.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
        this.geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(0), 3));
        this.geometry.setDrawRange(0, 0);

        // --- MATERIAL ---
        const material = new THREE.PointsMaterial({
            color: 0xffd700,
            size: 0.15,
            vertexColors: false,
            sizeAttenuation: true,
            blending: THREE.AdditiveBlending,
            depthTest: true,
            transparent: true,
            opacity: 0.9,
            clippingPlanes: [], // Start empty (disabled)
            clipIntersection: false
        });

        this.cloud = new THREE.Points(this.geometry, material);
        this.scene.add(this.cloud);

        this.injectUI();
        this.startBuild();

        this.resizeObserver = new ResizeObserver(() => this.onResize());
        this.resizeObserver.observe(this.container);
        this.renderer.setAnimationLoop(() => this.animate());
    }

    injectUI() {
        const style = document.createElement('style');
        style.innerHTML = `
            .qc-ui-container {
                position: absolute; top: 20px; right: 20px;
                display: flex; flex-direction: column; align-items: flex-end; gap: 10px;
                font-family: monospace; color: #eee; z-index: 1000;
            }
            .qc-toggle {
                width: 40px; height: 40px;
                background: rgba(10,10,10,0.9);
                border: 1px solid #444; border-radius: 4px;
                color: #ffd700; cursor: pointer;
                display: flex; justify-content: center; align-items: center;
                font-size: 24px; font-weight: bold; transition: 0.2s;
            }
            .qc-toggle:hover { background: #222; border-color: #ffd700; }
            .qc-panel {
                width: 300px; background: rgba(10,10,10,0.95);
                backdrop-filter: blur(10px); border: 1px solid #333; border-radius: 8px;
                padding: 15px; 
                display: flex; flex-direction: column; gap: 12px;
                box-shadow: 0 10px 30px rgba(0,0,0,0.5);
                transition: opacity 0.3s, transform 0.3s;
            }
            .qc-panel.hidden {
                opacity: 0; pointer-events: none; transform: translateY(-10px);
                position: absolute;
            }
            .qc-row { display: flex; justify-content: space-between; align-items: center; font-size: 12px; }
            .qc-input { width: 45%; background: #222; border: 1px solid #444; color: #fff; padding: 4px; border-radius: 4px; }
            .qc-range { -webkit-appearance: none; width: 50%; height: 4px; background: #444; border-radius: 2px; outline: none; }
            .qc-range::-webkit-slider-thumb { -webkit-appearance: none; width: 14px; height: 14px; background: #ffd700; border-radius: 50%; cursor: pointer; }
            
            /* Custom Toggle Switch */
            .qc-switch { position: relative; display: inline-block; width: 34px; height: 18px; }
            .qc-switch input { opacity: 0; width: 0; height: 0; }
            .qc-slider { position: absolute; cursor: pointer; top: 0; left: 0; right: 0; bottom: 0; background-color: #444; transition: .4s; border-radius: 18px; }
            .qc-slider:before { position: absolute; content: ""; height: 12px; width: 12px; left: 3px; bottom: 3px; background-color: white; transition: .4s; border-radius: 50%; }
            input:checked + .qc-slider { background-color: #ffd700; }
            input:checked + .qc-slider:before { transform: translateX(16px); background-color: black; }

            .qc-btn {
                background: #ffd700; color: #000; border: none; padding: 10px;
                font-weight: bold; cursor: pointer; border-radius: 4px;
                text-transform: uppercase; letter-spacing: 1px; transition: 0.2s; text-align: center;
            }
            .qc-btn:hover { background: #fff; }
            .qc-btn:disabled { background: #333; color: #888; cursor: wait; border: 1px solid #444; }
            
            .qc-progress-container { width: 100%; height: 6px; background: #222; border-radius: 3px; overflow: hidden; margin-top: 5px; border: 1px solid #333; }
            .qc-progress-bar { 
                width: 0%; height: 100%; 
                background: linear-gradient(45deg, #ffd700 25%, #ffea00 25%, #ffea00 50%, #ffd700 50%, #ffd700 75%, #ffea00 75%, #ffea00 100%);
                background-size: 20px 20px; animation: qc-stripe 1s linear infinite; transition: width 0.2s; 
            }
            @keyframes qc-stripe { 0% { background-position: 0 0; } 100% { background-position: 20px 20px; } }
            
            .qc-divider { height: 1px; background: #333; margin: 5px 0; }
            .qc-note { font-size: 10px; color: #888; text-align: right; margin-top: -8px; }
        `;
        document.head.appendChild(style);

        const wrapper = document.createElement('div');
        wrapper.className = 'qc-ui-container';
        
        const toggleBtn = document.createElement('button');
        toggleBtn.className = 'qc-toggle';
        toggleBtn.innerHTML = '×';

        this.panel = document.createElement('div');
        this.panel.className = 'qc-panel';
        this.panel.innerHTML = `
            <div class="qc-row">
                <label>RADIUS</label>
                <input type="number" id="qc-radius" class="qc-input" value="${this.params.radius}" min="5" max="50" step="1">
            </div>
            <div class="qc-row">
                <label>DENSITY</label>
                <select id="qc-density" class="qc-input">
                    <option value="1.1">Low (Sparse)</option>
                    <option value="1.5" selected>Med (Standard)</option>
                    <option value="1.9">High (Dense)</option>
                    <option value="2.3">Ultra (Dense+)</option>
                </select>
            </div>
            <div class="qc-row">
                <label>COLOR MODE</label>
                <select id="qc-colormode" class="qc-input">
                    <option value="gold" selected>Standard Gold</option>
                    <option value="spectral">Spectral Heatmap</option>
                </select>
            </div>
            <div class="qc-row">
                <label title="Perpendicular Space Shift">PHASON DRIFT</label>
                <input type="range" id="qc-phason" class="qc-range" min="-4.0" max="4.0" step="0.1" value="${this.params.phason}">
            </div>
            <div class="qc-note">(Requires Re-Render)</div>

            <div class="qc-divider"></div>

            <div class="qc-row">
                <label style="color:#ffd700">ENABLE SLICING</label>
                <label class="qc-switch">
                    <input type="checkbox" id="qc-slice-toggle">
                    <span class="qc-slider"></span>
                </label>
            </div>
            <div id="qc-slice-controls" style="opacity:0.3; pointer-events:none; transition:0.3s">
                <div class="qc-row">
                    <label>AUTO-SCAN (CT MODE)</label>
                    <label class="qc-switch">
                        <input type="checkbox" id="qc-scan-toggle">
                        <span class="qc-slider"></span>
                    </label>
                </div>
                <div class="qc-row">
                    <label>SLICE POSITION</label>
                    <input type="range" id="qc-slice-pos" class="qc-range" min="-15" max="15" step="0.1" value="${this.params.slicePos}">
                </div>
                <div class="qc-row">
                    <label>SLICE THICKNESS</label>
                    <input type="range" id="qc-slice-thick" class="qc-range" min="0.1" max="5.0" step="0.1" value="${this.params.sliceThickness}">
                </div>
            </div>

            <div class="qc-divider"></div>

            <div class="qc-row">
                <label>ROTATION SPEED</label>
                <input type="range" id="qc-speed" class="qc-range" min="0" max="5" step="0.05" value="${this.params.speed}">
            </div>

            <button id="qc-render" class="qc-btn">RE-RENDER</button>
            <div class="qc-progress-container">
                <div id="qc-progress" class="qc-progress-bar"></div>
            </div>
        `;

        wrapper.appendChild(toggleBtn);
        wrapper.appendChild(this.panel);
        this.container.appendChild(wrapper);

        // --- Event Listeners ---
        
        // Toggle Panel
        let isVisible = true;
        toggleBtn.addEventListener('click', () => {
            isVisible = !isVisible;
            if (isVisible) {
                this.panel.classList.remove('hidden');
                toggleBtn.innerHTML = '×';
            } else {
                this.panel.classList.add('hidden');
                toggleBtn.innerHTML = '≡';
            }
        });

        // Slicing Toggles
        const sliceGroup = this.panel.querySelector('#qc-slice-controls');
        this.panel.querySelector('#qc-slice-toggle').addEventListener('change', (e) => {
            this.params.sliceEnabled = e.target.checked;
            sliceGroup.style.opacity = this.params.sliceEnabled ? '1' : '0.3';
            sliceGroup.style.pointerEvents = this.params.sliceEnabled ? 'all' : 'none';
            
            if (this.params.sliceEnabled) {
                this.cloud.material.clippingPlanes = this.clippingPlanes;
            } else {
                this.cloud.material.clippingPlanes = [];
            }
            this.cloud.material.needsUpdate = true;
        });

        this.panel.querySelector('#qc-scan-toggle').addEventListener('change', (e) => {
            this.params.autoScan = e.target.checked;
        });

        this.panel.querySelector('#qc-slice-pos').addEventListener('input', (e) => {
            this.params.slicePos = parseFloat(e.target.value);
            // Disable auto-scan if user moves slider manually
            if (this.params.autoScan) {
                this.params.autoScan = false;
                this.panel.querySelector('#qc-scan-toggle').checked = false;
            }
        });

        this.panel.querySelector('#qc-slice-thick').addEventListener('input', (e) => {
            this.params.sliceThickness = parseFloat(e.target.value);
        });


        // Standard Controls
        this.panel.querySelector('#qc-colormode').addEventListener('change', (e) => {
            const mode = e.target.value;
            this.params.useVertexColors = (mode === 'spectral');
            this.updateMaterialMode();
        });

        this.panel.querySelector('#qc-speed').addEventListener('input', (e) => {
            this.params.speed = parseFloat(e.target.value);
            if (this.controls) this.controls.autoRotateSpeed = this.params.speed;
        });

        this.panel.querySelector('#qc-phason').addEventListener('input', (e) => {
            this.params.phason = parseFloat(e.target.value);
        });

        this.panel.querySelector('#qc-render').addEventListener('click', () => {
            const radius = parseFloat(this.panel.querySelector('#qc-radius').value);
            this.params.radius = Number.isFinite(radius) ? Math.max(1, Math.min(50, radius)) : 13.0;
            this.panel.querySelector('#qc-radius').value = this.params.radius;
            this.params.perpWin = parseFloat(this.panel.querySelector('#qc-density').value);
            this.startBuild();
        });

        this.progressBar = this.panel.querySelector('#qc-progress');
        this.renderBtn = this.panel.querySelector('#qc-render');
    }

    updateMaterialMode() {
        if (this.params.useVertexColors) {
            this.cloud.material.color.setHex(0xffffff);
            this.cloud.material.vertexColors = true;
        } else {
            this.cloud.material.color.setHex(0xffd700);
            this.cloud.material.vertexColors = false;
        }
        this.cloud.material.needsUpdate = true;
    }

    updateCameraZoom() {
        const fov = this.camera.fov * (Math.PI / 180);
        const camDist = (this.params.radius * 2.2) / Math.tan(fov / 2);
        if (this.controls) {
            const dir = this.camera.position.clone().normalize();
            this.camera.position.copy(dir.multiplyScalar(camDist));
        } else {
            this.camera.position.set(camDist, camDist * 0.5, camDist);
        }
    }

    startBuild() {
        if (this.worker) {
            this.worker.terminate();
            this.worker = null;
        }
        if (this.workerURL) {
            URL.revokeObjectURL(this.workerURL);
            this.workerURL = null;
        }

        this.acceptedCount = 0;
        this.geometry.setDrawRange(0, 0);

        this.progressBar.style.width = '0%';
        this.renderBtn.disabled = true;
        this.renderBtn.textContent = "GENERATING...";

        this.updateMaterialMode();
        this.updateCameraZoom();

        // Update the UI range slider min/max to match the new radius
        const posSlider = this.panel.querySelector('#qc-slice-pos');
        posSlider.min = -this.params.radius;
        posSlider.max = this.params.radius;

        const workerCode = `
            function inv3x3(m) {
                const a = m[0], b = m[1], c = m[2];
                const d = m[3], e = m[4], f = m[5];
                const g = m[6], h = m[7], i = m[8];
                const A = e*i - f*h, B = -(d*i - f*g), C = d*h - e*g;
                const D = -(b*i - c*h), E = a*i - c*g, F = -(a*h - b*g);
                const G = b*f - c*e, H = -(a*f - c*d), I = a*e - b*d;
                const det = a*A + b*B + c*C;
                return [A/det, D/det, G/det, B/det, E/det, H/det, C/det, F/det, I/det];
            }

            onmessage = e => {
                const { P, W, perpWin, clipR, phason } = e.data;
                const P0 = P.slice(0, 6), P1 = P.slice(6, 12), P2 = P.slice(12, 18);
                const W0 = W.slice(0, 6), W1 = W.slice(6, 12), W2 = W.slice(12, 18);

                const perpWinSq = perpWin * perpWin;
                const clipRSq = clipR * clipR;

                // Because [P; W][P; W]^T = 2*I_6, any valid lattice vector v satisfies
                // ||v - c||^2 = 0.5*(||P v||^2 + ||W v + ph||^2) <= 0.5*(clipR^2 + perpWin^2)
                // with c = -0.5 * W^T * [phason, phason, phason].
                const c = new Float64Array(6);
                for (let i = 0; i < 6; i++) {
                    c[i] = -0.5 * phason * (W0[i] + W1[i] + W2[i]);
                }

                const vNormSqMax = 0.5 * (clipRSq + perpWinSq) + 1e-9;
                const halfW = 0.5 * (clipR + perpWin) + 1e-9;

                // Invert the right 3x3 block W_R so (v3, v4, v5) are tightly bounded for each (v0, v1, v2).
                const invWR = inv3x3([
                    W0[3], W0[4], W0[5],
                    W1[3], W1[4], W1[5],
                    W2[3], W2[4], W2[5]
                ]);
                const inv00 = invWR[0], inv01 = invWR[1], inv02 = invWR[2];
                const inv10 = invWR[3], inv11 = invWR[4], inv12 = invWR[5];
                const inv20 = invWR[6], inv21 = invWR[7], inv22 = invWR[8];

                const rad3 = Math.hypot(inv00, inv01, inv02) * perpWin + 1e-9;
                const rad4 = Math.hypot(inv10, inv11, inv12) * perpWin + 1e-9;
                const rad5 = Math.hypot(inv20, inv21, inv22) * perpWin + 1e-9;

                let capacity = 32768;
                let positions = new Float32Array(capacity * 3);
                let colors = new Float32Array(capacity * 3);
                let count = 0;

                const sMax = Math.min(halfW, Math.sqrt(vNormSqMax));
                const lo0 = Math.ceil(c[0] - sMax);
                const hi0 = Math.floor(c[0] + sMax);
                const totalSteps = Math.max(1, hi0 - lo0 + 1);
                let lastPct = 0;

                for (let v0 = lo0; v0 <= hi0; v0++) {
                    const d0 = v0 - c[0];
                    const r0 = vNormSqMax - d0 * d0;
                    if (r0 < 0) continue;

                    const s0 = Math.min(halfW, Math.sqrt(r0));
                    const lo1 = Math.ceil(c[1] - s0);
                    const hi1 = Math.floor(c[1] + s0);
                    const wx0 = phason + W0[0] * v0;
                    const wy0 = phason + W1[0] * v0;
                    const wz0 = phason + W2[0] * v0;
                    const px0 = P0[0] * v0;
                    const py0 = P1[0] * v0;
                    const pz0 = P2[0] * v0;

                    for (let v1 = lo1; v1 <= hi1; v1++) {
                        const d1 = v1 - c[1];
                        const r1 = r0 - d1 * d1;
                        if (r1 < 0) continue;

                        const s1 = Math.min(halfW, Math.sqrt(r1));
                        const lo2 = Math.ceil(c[2] - s1);
                        const hi2 = Math.floor(c[2] + s1);
                        const wx1 = wx0 + W0[1] * v1;
                        const wy1 = wy0 + W1[1] * v1;
                        const wz1 = wz0 + W2[1] * v1;
                        const px1 = px0 + P0[1] * v1;
                        const py1 = py0 + P1[1] * v1;
                        const pz1 = pz0 + P2[1] * v1;

                        for (let v2 = lo2; v2 <= hi2; v2++) {
                            const d2 = v2 - c[2];
                            if (r1 - d2 * d2 < 0) continue;

                            const wx2 = wx1 + W0[2] * v2;
                            const wy2 = wy1 + W1[2] * v2;
                            const wz2 = wz1 + W2[2] * v2;
                            const px2 = px1 + P0[2] * v2;
                            const py2 = py1 + P1[2] * v2;
                            const pz2 = pz1 + P2[2] * v2;

                            const c3 = -(inv00 * wx2 + inv01 * wy2 + inv02 * wz2);
                            const c4 = -(inv10 * wx2 + inv11 * wy2 + inv12 * wz2);
                            const c5 = -(inv20 * wx2 + inv21 * wy2 + inv22 * wz2);

                            const lo3 = Math.ceil(c3 - rad3), hi3 = Math.floor(c3 + rad3);
                            const lo4 = Math.ceil(c4 - rad4), hi4 = Math.floor(c4 + rad4);
                            const lo5 = Math.ceil(c5 - rad5), hi5 = Math.floor(c5 + rad5);

                            for (let v3 = lo3; v3 <= hi3; v3++) {
                                const wx3 = wx2 + W0[3] * v3;
                                const wy3 = wy2 + W1[3] * v3;
                                const wz3 = wz2 + W2[3] * v3;
                                const px3 = px2 + P0[3] * v3;
                                const py3 = py2 + P1[3] * v3;
                                const pz3 = pz2 + P2[3] * v3;

                                for (let v4 = lo4; v4 <= hi4; v4++) {
                                    const wx4 = wx3 + W0[4] * v4;
                                    const wSq0 = wx4 * wx4;
                                    if (wSq0 > perpWinSq) continue;

                                    const wy4 = wy3 + W1[4] * v4;
                                    const wz4 = wz3 + W2[4] * v4;
                                    const px4 = px3 + P0[4] * v4;
                                    const py4 = py3 + P1[4] * v4;
                                    const pz4 = pz3 + P2[4] * v4;

                                    for (let v5 = lo5; v5 <= hi5; v5++) {
                                        const wy = wy4 + W1[5] * v5;
                                        let wDistSq = wSq0 + wy * wy;
                                        if (wDistSq > perpWinSq) continue;

                                        const wz = wz4 + W2[5] * v5;
                                        wDistSq += wz * wz;
                                        if (wDistSq > perpWinSq) continue;

                                        const px = px4 + P0[5] * v5;
                                        const py = py4 + P1[5] * v5;
                                        const pz = pz4 + P2[5] * v5;
                                        if (px * px + py * py + pz * pz > clipRSq) continue;

                                        if (count === capacity) {
                                            capacity *= 2;
                                            const nextPos = new Float32Array(capacity * 3);
                                            nextPos.set(positions);
                                            positions = nextPos;
                                            const nextCol = new Float32Array(capacity * 3);
                                            nextCol.set(colors);
                                            colors = nextCol;
                                        }

                                        const t = Math.sqrt(wDistSq) / perpWin;
                                        let r, g, b;
                                        if (t < 0.5) {
                                            const localT = t * 2.0;
                                            r = 0.5 * localT;
                                            g = 1.0 - localT;
                                            b = 1.0;
                                        } else {
                                            const localT = (t - 0.5) * 2.0;
                                            r = 0.5 + 0.5 * localT;
                                            g = 0.0;
                                            b = 1.0 - 0.8 * localT;
                                        }

                                        const idx = count * 3;
                                        positions[idx] = px;
                                        positions[idx + 1] = py;
                                        positions[idx + 2] = pz;
                                        colors[idx] = r;
                                        colors[idx + 1] = g;
                                        colors[idx + 2] = b;
                                        count++;
                                    }
                                }
                            }
                        }
                    }

                    const pct = Math.floor(((v0 - lo0 + 1) / totalSteps) * 100);
                    if (pct >= lastPct + 10 && pct < 100) {
                        lastPct = pct;
                        postMessage({ type: 'progress', progress: pct });
                    }
                }

                const outPos = positions.slice(0, count * 3);
                const outCol = colors.slice(0, count * 3);
                postMessage(
                    { type: 'done', count, positions: outPos.buffer, colors: outCol.buffer },
                    [outPos.buffer, outCol.buffer]
                );
            };
        `;

        const blob = new Blob([workerCode], { type: "text/javascript" });
        this.workerURL = URL.createObjectURL(blob);
        const cfg = this.STRUCTURES[this.params.structure];

        const worker = new Worker(this.workerURL);
        worker.onmessage = (e) => this.handleWorkerMessage(e);
        worker.postMessage({
            P: cfg.P,
            W: cfg.W,
            perpWin: this.params.perpWin,
            clipR: this.params.radius,
            phason: this.params.phason
        });
        this.worker = worker;
    }

    handleWorkerMessage(e) {
        if (e.data.type === 'progress') {
            this.progressBar.style.width = `${e.data.progress}%`;
            this.renderBtn.textContent = `GENERATING... ${e.data.progress}%`;
            return;
        }

        if (e.data.type === 'done') {
            const positions = new Float32Array(e.data.positions);
            const colors = new Float32Array(e.data.colors);
            this.acceptedCount = e.data.count;

            this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
            this.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
            this.geometry.setDrawRange(0, this.acceptedCount);
            this.geometry.computeBoundingSphere();

            this.progressBar.style.width = '100%';
            this.renderBtn.disabled = false;
            this.renderBtn.textContent = "RE-RENDER";

            if (this.worker) {
                this.worker.terminate();
                this.worker = null;
            }
            if (this.workerURL) {
                URL.revokeObjectURL(this.workerURL);
                this.workerURL = null;
            }
        }
    }

    onResize() {
        if (!this.container || !this.camera || !this.renderer) return;
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;
        this.renderer.setSize(width, height);
        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
    }

    animate() {
        this.controls.update();
        
        // Handle CT-Scan Slicing Logic
        if (this.params.sliceEnabled) {
            let zPos = this.params.slicePos;

            // Auto Scan Animation
            if (this.params.autoScan) {
                const time = Date.now() * 0.001;
                zPos = Math.sin(time) * (this.params.radius * 0.8); // Oscillate
                
                // Update UI slider to reflect auto movement
                this.panel.querySelector('#qc-slice-pos').value = zPos;
                this.params.slicePos = zPos;
            }

            // Update Clipping Planes
            // Plane 1 (Bottom): Normal (0,0,1) -> Keeps Z > Constant
            // We want Z > (zPos - thickness/2) -> Constant = zPos - thickness/2
            this.planeBottom.constant = -(zPos - this.params.sliceThickness/2);
            
            // Plane 2 (Top): Normal (0,0,-1) -> Keeps Z < Constant (wait, opposite)
            // Plane math: ax + by + cz + d = 0.
            // Normal (0,0,1), constant C: z + C = 0 => z = -C. 
            // ThreeJS Plane: dot(normal, point) + constant > 0 is VISIBLE.
            
            // Bottom Plane: Normal(0,0,1). Visible if z + C > 0 => z > -C.
            // We want z > zPos - thick/2. So -C = zPos - thick/2 => C = -(zPos - thick/2).
            this.planeBottom.constant = -(zPos - this.params.sliceThickness / 2);

            // Top Plane: Normal(0,0,-1). Visible if -z + C > 0 => z < C.
            // We want z < zPos + thick/2. So C = zPos + thick/2.
            this.planeTop.constant = (zPos + this.params.sliceThickness / 2);
        }

        this.renderer.render(this.scene, this.camera);
    }
}