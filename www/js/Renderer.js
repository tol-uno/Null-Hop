// requires regl and mat4 functions (lookAt and ortho)

function parseRGB(rgbString) {
    // Parses "rgb(120,10,85)" strings to normalized RGB arrays [0.47, 0.04, 0.33]
    // FIX should store Map color data in normalized RBG arrays so that this function is not needed.

    // Extract numbers (supports decimals for alpha too)
    const matches = rgbString.match(/[\d.]+/g);

    // Return only [r, g, b] normalized
    return matches.slice(0, 3).map((num) => parseInt(num, 10) / 255);
}

function getLightVector(lightDirectionDeg, lightAngleDeg) {
    // FIX Should store light vector as a real vector so we dont need this function.
    const dir = (lightDirectionDeg * Math.PI) / 180;
    const ang = (lightAngleDeg * Math.PI) / 180;

    const x = Math.cos(ang) * Math.cos(dir);
    const y = -Math.sin(ang);
    const z = Math.cos(ang) * Math.sin(dir);

    return [x, y, z];
}

// Fixed 45deg military orthographic camera
const CAMERA_EYE_HEIGHT = 10;
const CAMERA_EYE_Z_OFFSET = 10;
const GROUND_VIEW_SAFETY_MARGIN = 2; // world units
const PLAYER_SIZE = 32;
// arrow on top of player
// TODO: get color from map style. Or a function that auto-generates appropriate color based on playerColor
const PLAYER_ARROW_COLOR = [0.8, 0.8, 0.8];
const PLAYER_ARROW_LIFT = 0.05; // 0.05 world units above player top face to avoid z-fighting

// Editor overlay strokes are drawn in framebuffer pixels so they stay uniform
// regardless of zoom or viewport size.
const PLATFORM_SELECTION_LINE_THICKNESS_PX = 3; // thickness of outline around selected platforms in screen pixel units. (stays same width on screen no matter zoom)
const PLAYERSTART_SELECTION_LINE_THICKNESS = 4; // thickness of circle around playerStart/respawn wireframes when theyre selected
const CHECKPOINT_SELECTION_LINE_THICKNESS = 8; // thickness of circle drawn around checkpoint control points when theyre selected
const CHECKPOINT_LINE_WIDTH = 4; // thickness of checkpoint trigger lines
const CHECKPOINT_LINE_Y = 0.05; // lift UI slightly above top of platforms (y = 0)
const CHECKPOINT_CONNECTOR_WIDTH = 1; // lines drawn between checkpoint control points and playerRespawn
const CHECKPOINT_CONTROL_RADIUS = 20;
const CHECKPOINT_CONTROL_SEGMENTS = 24; // resolution of the circle mesh
const CHECKPOINT_RESPAWN_WIREFRAME_WIDTH = 2;

// Growable world-space triangle list backed by a dynamic regl buffer.
// Overlay geometry is generated on the CPU in screen space then mapped back
// into world space, so it needs a buffer that can grow as selections change.
class UiMesh {
    #regl = null;
    #data = new Float32Array(768);
    #capacityBytes = 0;

    vertexCount = 0;
    buffer = null;

    constructor(regl) {
        this.#regl = regl;
    }

    begin() {
        this.vertexCount = 0;
    }

    push(x, y, z) {
        const nextCount = this.vertexCount + 1;
        const needed = nextCount * 3;

        if (needed > this.#data.length) {
            // Grow generously so a few extra vertices do not reallocate every frame.
            const size = Math.max(needed, Math.ceil(this.#data.length * 1.5));
            const grown = new Float32Array(size);
            grown.set(this.#data);
            this.#data = grown;
        }

        const i = this.vertexCount * 3;
        this.#data[i] = x;
        this.#data[i + 1] = y;
        this.#data[i + 2] = z;
        this.vertexCount = nextCount;
    }

    upload() {
        if (this.vertexCount === 0) return;

        const used = this.#data.subarray(0, this.vertexCount * 3);

        if (!this.buffer || used.byteLength > this.#capacityBytes) {
            if (this.buffer) this.buffer.destroy();
            this.buffer = this.#regl.buffer({ data: used, usage: "dynamic" });
            this.#capacityBytes = used.byteLength;
        } else {
            this.buffer.subdata(used, 0);
        }
    }

    destroy() {
        if (this.buffer) this.buffer.destroy();
        this.buffer = null;
        this.#data = new Float32Array(768);
        this.#capacityBytes = 0;
        this.vertexCount = 0;
    }
}

class Renderer {
    #canvas = null;
    #aspectRatio = null;
    #camera = {
        x: 0,
        y: 10,
        z: 0,
        zoom: 300,
    };

    #halfX = 0;
    #halfZ = 0;
    #shadowNormalOffset = 0;
    #shadowDepthBias = 0;

    #lightView = new Float32Array(16);
    #lightProjection = new Float32Array(16);
    #projection = new Float32Array(16);
    #view = new Float32Array(16);

    editorMode = false; // optimizes rendering for 'dynamic' vs 'static' mapData TODO
    #initialized = false;
    #regl = null;

    #SHADOW_RES = 1024;
    #shadowMap = null;
    #shadowFrameBufferObject = null;

    #positionBuffer = null;
    #normalBuffer = null;
    #cubeElements = null;

    #arrowPositionBuffer = null;
    #arrowColor = null;
    #arrowTranslate = [0, 0, 0];

    // Editor selection outline
    #overlayColor = [0.0, 0.0, 0.0]; // default black fallback color
    #selectionMesh = null;
    #selectedPlatforms = [];
    #selectionOutlineDirty = true; // marks the outline data as old/outdated in need of update
    #lastOutlineZoom = -1; // these lastOutline vars are used to track if zoom or canvas has changed
    #lastOutlineCanvasWidth = -1; // when a change is detected the platformOutline geometry needs to be updated
    #lastOutlineCanvasHeight = -1; // these can everntually be KILLed because MapEditor will report its own dirty data

    // Checkpoint MapEditor (or debug mode) visuals
    #checkpointLineMesh = null; // contains quads for all checkpoint lines
    #checkpointLineDirty = true;
    #checkpointData = []; // snapshot of checkpoint coords for change detection KILL Eventually
    #mapEditorUiMesh = null; // occluded checkpoint: control points, respawn wireframe, connector lines, selection rings.
    #mapEditorUiMeshDirty = true;
    #selectedCheckpointParts = []; // [{checkpointIndex, part}] part 1 = trigger1, 2 = trigger2, 3 = respawn

    #playerOcclusionWireframeMesh = null; // mesh and buffer that stores player's wireframe (shown as xray when player is behind walls)

    #mapData = null;

    #drawCommandProps = {};

    #globalScope = null; // This command encapsulates the common state between drawNormal and drawDepth
    #drawInstancedCubesDepth = null;
    #drawInstancedCubes = null;
    #drawPlayerArrow = null;
    #drawFlatColor = null;

    constructor(targetCanvas) {
        this.#canvas = targetCanvas;
    }

    init(width, height) {
        if (this.#initialized) return;

        this.resize(width, height);

        this.#regl = createREGL({
            canvas: this.#canvas,
            extensions: ["ANGLE_instanced_arrays", "WEBGL_depth_texture"],
            attributes: { antialias: true, alpha: false, premultipliedAlpha: false, powerPreference: "high-performance" },

            // powerPreference:
            // 'high-performance' prioritize fast performance, not battery life
            // 'default' lets the browser choose
            // 'low-power' favors energy efficiency

            onDone: function (error) {
                if (error) {
                    console.error(`regl error: ${error}`);
                    return;
                }
            },
        });

        // set up geometry buffers
        this.#positionBuffer = this.#regl.buffer({
            data: cubeVertexPosition,
            type: "float32",
        });

        this.#normalBuffer = this.#regl.buffer({
            data: cubeVertexNormal,
            type: "float32", // maybe not float?
        });

        this.#cubeElements = this.#regl.elements(cubeElements);

        this.#arrowPositionBuffer = this.#regl.buffer({
            data: playerArrowPositions,
            type: "float32",
        });
        this.#arrowColor = PLAYER_ARROW_COLOR;

        this.#shadowMap = this.#regl.texture({
            width: this.#SHADOW_RES,
            height: this.#SHADOW_RES,
            format: "depth",
            type: "uint32",
            min: "nearest",
            mag: "nearest", // minification and magnification algorithms
        });

        this.#shadowFrameBufferObject = this.#regl.framebuffer({
            color: this.#regl.renderbuffer({
                // Unused, but required to create a complete framebuffer
                width: this.#SHADOW_RES,
                height: this.#SHADOW_RES,
                format: "rgb565", // 2 bytes/pixel
            }),
            depth: this.#shadowMap,
        });

        this.#selectionMesh = new UiMesh(this.#regl);
        this.#checkpointLineMesh = new UiMesh(this.#regl);
        this.#mapEditorUiMesh = new UiMesh(this.#regl);
        this.#playerOcclusionWireframeMesh = new UiMesh(this.#regl);

        this.#createCommands(); // add a flag for whether these commands should be built using dynamic attributes (when in Map Editor) vs static attributes (when in normal mode).
        // when not in map editor, MOST of the buffers never change frame to frame except for the player's transforms.

        this.#initialized = true;
    }

    #createCommands() {
        this.#globalScope = this.#regl({
            uniforms: {
                lightVector: this.#regl.prop("lightVector"),
                lightView: this.#regl.prop("lightView"),
                lightProjection: this.#regl.prop("lightProjection"),
                projection: this.#regl.prop("projection"),
                view: this.#regl.prop("view"),
            },
        });

        this.#drawInstancedCubesDepth = this.#regl({
            attributes: {
                position: {
                    buffer: this.#positionBuffer,
                    size: 3,
                },

                translate: {
                    buffer: this.#regl.prop("translateBuffer"),
                    size: 3,
                    divisor: 1,
                },
                scale: {
                    buffer: this.#regl.prop("scaleBuffer"),
                    size: 3,
                    divisor: 1,
                },
                rotation: {
                    buffer: this.#regl.prop("rotationBuffer"),
                    size: 1,
                    divisor: 1,
                },
            },

            elements: this.#cubeElements,

            framebuffer: this.#shadowFrameBufferObject,

            instances: this.#regl.prop("shadowCasterCount"), // this excludes the ground from shadow pass
            colorMask: [false, false, false, false], // depth only

            cull: { enable: true },

            vert: `
            precision highp float;

            attribute vec3 position;
            attribute vec3 translate;
            attribute vec3 scale;
            attribute float rotation;

            uniform mat4 lightProjection; // no need to import both of these. multiply them OUTSIDE the shader FIX
            uniform mat4 lightView;

            mat4 getModelMatrix(vec3 t, float r, vec3 s) {
                mat4 model = mat4(1.0);
                model[3].xyz = t;

                float c = cos(r);
                float sin_r = sin(r);
                mat4 rotY = mat4(
                vec4(c, 0, -sin_r, 0),
                vec4(0, 1, 0, 0),
                vec4(sin_r, 0, c, 0),
                vec4(0, 0, 0, 1)
                );

                mat4 scl = mat4(
                vec4(s.x, 0, 0, 0),
                vec4(0, s.y, 0, 0),
                vec4(0, 0, s.z, 0),
                vec4(0, 0, 0, 1)
                );

                return model * rotY * scl;
            }

            void main() {
                mat4 model = getModelMatrix(translate, rotation, scale);
                vec4 worldPosition = model * vec4(position, 1.0);
                gl_Position = lightProjection * lightView * worldPosition;
            }
            `,
            frag: `
            precision mediump float;
            void main () {
                gl_FragColor = vec4(1.0);
            }
            `,
        });

        this.#drawInstancedCubes = this.#regl({
            attributes: {
                position: {
                    buffer: this.#positionBuffer,
                    size: 3,
                },
                normal: {
                    buffer: this.#normalBuffer,
                    size: 3,
                },
                translate: {
                    buffer: this.#regl.prop("translateBuffer"),
                    size: 3,
                    divisor: 1,
                },
                scale: {
                    buffer: this.#regl.prop("scaleBuffer"),
                    size: 3,
                    divisor: 1,
                },
                rotation: {
                    buffer: this.#regl.prop("rotationBuffer"),
                    size: 1,
                    divisor: 1,
                },
                instanceType: {
                    buffer: this.#regl.prop("instanceTypeBuffer"),
                    size: 1,
                    divisor: 1,
                },
            },

            uniforms: {
                shadowMap: this.#shadowMap,
                shadowNormalOffset: this.#regl.prop("shadowNormalOffset"),
                shadowDepthBias: this.#regl.prop("shadowDepthBias"),

                ambientLight: this.#regl.prop("ambientLight"),
                backgroundColor: this.#regl.prop("backgroundColor"),
                directLight: this.#regl.prop("directLight"),
                endZoneSideColor: this.#regl.prop("endZoneSideColor"),
                endZoneTopColor: this.#regl.prop("endZoneTopColor"),
                platformSideColor: this.#regl.prop("platformSideColor"),
                platformTopColor: this.#regl.prop("platformTopColor"),
                playerColor: this.#regl.prop("playerColor"),
                wallSideColor: this.#regl.prop("wallSideColor"),
                wallTopColor: this.#regl.prop("wallTopColor"),
            },

            elements: this.#cubeElements,

            instances: this.#regl.prop("instanceCount"),

            cull: { enable: true },

            vert: `
            precision highp float;

            attribute vec3 position;
            attribute vec3 normal;

            attribute vec3 translate;
            attribute vec3 scale;
            attribute float rotation;
            attribute float instanceType;

            uniform mat4 projection;
            uniform mat4 view;
            uniform mat4 lightProjection;
            uniform mat4 lightView;
            uniform float shadowNormalOffset;

            varying vec3 vNormal;
            varying vec4 vLightPos;
            varying float vInstanceType;

            mat4 getModelMatrix(vec3 t, float r, vec3 s) {
                mat4 model = mat4(1.0);
                model[3].xyz = t;

                float c = cos(r);
                float sin_r = sin(r);
                mat4 rotY = mat4(
                vec4(c, 0, -sin_r, 0),
                vec4(0, 1, 0, 0),
                vec4(sin_r, 0, c, 0),
                vec4(0, 0, 0, 1)
                );

                mat4 scl = mat4(
                vec4(s.x, 0, 0, 0),
                vec4(0, s.y, 0, 0),
                vec4(0, 0, s.z, 0),
                vec4(0, 0, 0, 1)
                );

                return model * rotY * scl;
            }

            void main() {
                mat4 model = getModelMatrix(translate, rotation, scale);

                vec4 worldPosition = model * vec4(position, 1.0);
                gl_Position = projection * view * worldPosition;

                vNormal = mat3(model) * normal;
                vec3 offsetPos = worldPosition.xyz + normalize(vNormal) * shadowNormalOffset;
                vLightPos = lightProjection * lightView * vec4(offsetPos, 1.0); // position as seen by the sun
                vInstanceType = instanceType; // pass to fragment shader
            }
            `,

            frag: `
            precision highp float;

            // Varying inputs from the vertex shader
            varying vec3 vNormal;         // Interpolated surface normal (world space or view space)
            varying vec4 vLightPos;       // Fragment position in light's projection space (for shadow lookup)
            varying float vInstanceType;  // Per-instance type data

            // Uniforms (global shader inputs)
            uniform sampler2D shadowMap;       // Shadow map texture (depth values from light's POV)
            uniform vec3 lightVector;          // Direction of the light (not normalized)
            uniform float shadowDepthBias;     // [add comment about what this is]

            uniform vec3 ambientLight;
            uniform vec3 backgroundColor;
            uniform vec3 directLight;
            uniform vec3 endZoneSideColor;
            uniform vec3 endZoneTopColor;
            uniform vec3 platformSideColor;
            uniform vec3 platformTopColor;
            uniform vec3 playerColor;
            uniform vec3 wallSideColor;
            uniform vec3 wallTopColor;

            const float SHADOW_TEXEL = 1.0 / float(${this.#SHADOW_RES});

            void main() {

                // determine if pixel should use top or side color
                bool isTop = (vNormal.y > 0.0);

                vec3 topColor = platformTopColor;
                vec3 sideColor = platformSideColor;

                if (vInstanceType == 1.0) {
                topColor = wallTopColor;
                sideColor = wallSideColor;
                }
                else if (vInstanceType == 2.0) {
                topColor = endZoneTopColor;
                sideColor = endZoneSideColor;
                }
                else if (vInstanceType == 3.0) {
                topColor = backgroundColor;
                sideColor = backgroundColor;
                }
                else if (vInstanceType == 4.0) {
                topColor = playerColor;
                sideColor = playerColor;
                }
                
                // set appropriate base color for pixel
                vec3 baseColor = isTop ? topColor : sideColor;

                // Lighting: Ambient + Diffuse
                vec3 ambient = ambientLight * baseColor;

                // Calculate diffuse lighting using Lambert's cosine law
                float cosTheta = dot(normalize(vNormal), -normalize(lightVector));
                float diffuseStrength = clamp(cosTheta, 0.0, 1.0);
                vec3 diffuse = directLight * baseColor * diffuseStrength;
                float bias = shadowDepthBias * (1.0 + 2.0 * (1.0 - diffuseStrength)); // slope-scaled bias

                // Shadow mapping: perspective divide, then NDC (Normalized Device Space) (-1..1) --> texture space (0..1)
                vec3 shadowCoord = vLightPos.xyz / vLightPos.w * 0.5 + 0.5;

                // 3x3 Percentage-closer filtering (PCF) with a fixed bias. Blurs shadows
                float lit = 0.0;
                
                const bool USE_PCF = false; // temp KILL eventually
                if (USE_PCF) {           
                    for (int x = -1; x <= 1; x++) {
                        for (int y = -1; y <= 1; y++) {
                            vec2 offset = vec2(float(x), float(y)) * SHADOW_TEXEL;
                            float closest = texture2D(shadowMap, shadowCoord.xy + offset).r;
                            lit += (shadowCoord.z - bias > closest) ? 0.0 : 1.0;
                        }
                    }
                    lit /= 9.0;  // 3 x 3 = 9
                } else {
                    // SKIP PCF FILTERING
                    float closest = texture2D(shadowMap, shadowCoord.xy).r;
                    lit = (shadowCoord.z - bias > closest) ? 0.0 : 1.0;
                }

                // If the projected shadow coordinate is outside the light's frustum, assume it's fully lit
                if (shadowCoord.x < 0.0 || shadowCoord.x > 1.0 || shadowCoord.y < 0.0 || shadowCoord.y > 1.0 || shadowCoord.z > 1.0) {
                    lit = 1.0;
                }

                // Final Color Output: Combine ambient and shadowed diffuse lighting
                vec3 finalColor = ambient + diffuse * lit;

                // Output the final color with full opacity
                gl_FragColor = vec4(finalColor, 1.0);
            }
        `,
        });

        // drawPlayerArrow can't be replaced by drawFlatColor because player arrow needs to be shaded
        this.#drawPlayerArrow = this.#regl({
            attributes: {
                position: {
                    buffer: this.#arrowPositionBuffer,
                    size: 3,
                },
            },

            uniforms: {
                // projection, view, lightVector, lightView and lightProjection are
                // provided by #globalScope

                shadowMap: this.#shadowMap,
                shadowNormalOffset: this.#regl.prop("shadowNormalOffset"),
                shadowDepthBias: this.#regl.prop("shadowDepthBias"),

                ambientLight: this.#regl.prop("ambientLight"),
                directLight: this.#regl.prop("directLight"),

                arrowTranslate: this.#regl.prop("arrowTranslate"),
                arrowRotation: this.#regl.prop("arrowRotation"),
                arrowColor: this.#regl.prop("arrowColor"),
            },

            count: playerArrowPositions.length,
            primitive: "triangles",

            // Depth test so walls/platforms hide the arrow, but do not write depth:
            // the arrow is a decal sitting just above the player's top face.
            depth: { enable: true, func: "lequal", mask: false },
            cull: { enable: false },

            vert: `
            precision highp float;

            attribute vec3 position;

            uniform mat4 projection;
            uniform mat4 view;
            uniform mat4 lightProjection;
            uniform mat4 lightView;
            uniform vec3 arrowTranslate;
            uniform float arrowRotation;
            uniform float shadowNormalOffset;

            varying vec4 vLightPos;

            void main() {
                // Same Y rotation convention as the instanced cube shader
                float c = cos(arrowRotation);
                float s = sin(arrowRotation);
                vec3 rotated = vec3(c * position.x + s * position.z, position.y, -s * position.x + c * position.z);

                vec3 worldPosition = rotated + arrowTranslate;
                gl_Position = projection * view * vec4(worldPosition, 1.0);

                // The arrow is coplanar with the player's top face, so its normal is
                // always (0, 1, 0). Use the same normal offset as the cube shader so
                // the arrow samples the same shadow texel as the top face.
                vec3 lightSpacePosition = worldPosition + vec3(0.0, 1.0, 0.0) * shadowNormalOffset;
                vLightPos = lightProjection * lightView * vec4(lightSpacePosition, 1.0);
            }
            `,

            frag: `
            precision highp float;

            uniform sampler2D shadowMap;
            uniform vec3 lightVector;
            uniform vec3 ambientLight;
            uniform vec3 directLight;
            uniform vec3 arrowColor;
            uniform float shadowDepthBias;

            varying vec4 vLightPos;

            void main() {
                // Coplanar with the player's top face
                vec3 normal = vec3(0.0, 1.0, 0.0);

                // Lighting: Ambient + Diffuse (same as the instanced cube shader)
                vec3 ambient = ambientLight * arrowColor;

                float cosTheta = dot(normal, -normalize(lightVector));
                float diffuseStrength = clamp(cosTheta, 0.0, 1.0);
                vec3 diffuse = directLight * arrowColor * diffuseStrength;

                float bias = shadowDepthBias * (1.0 + 2.0 * (1.0 - diffuseStrength)); // slope-scaled bias

                // Shadow mapping: perspective divide, then NDC (-1..1) --> texture space (0..1)
                vec3 shadowCoord = vLightPos.xyz / vLightPos.w * 0.5 + 0.5;
                float closest = texture2D(shadowMap, shadowCoord.xy).r;
                float lit = (shadowCoord.z - bias > closest) ? 0.0 : 1.0;

                // Outside the light's frustum, assume the arrow is fully lit
                if (shadowCoord.x < 0.0 || shadowCoord.x > 1.0 || shadowCoord.y < 0.0 || shadowCoord.y > 1.0 || shadowCoord.z > 1.0) {
                    lit = 1.0;
                }

                gl_FragColor = vec4(ambient + diffuse * lit, 1.0);
            }
            `,
        });

        // draws geometry (UI) in a flat color. Used for:
        // player xray, checkpoints, platform selection outlines, and all other MapEditor non-DOM UI.
        // depthEnable prop allows drawn UI to be occluded or be drawn on top of GameMap
        // Required props: buffer, color, vertexCount, depthEnable, depthFunc
        this.#drawFlatColor = this.#regl({
            attributes: {
                position: {
                    buffer: this.#regl.prop("buffer"),
                    size: 3,
                },
            },

            uniforms: {
                color: this.#regl.prop("color"),
                // projection and view are provided by #globalScope
            },

            count: this.#regl.prop("vertexCount"),
            primitive: "triangles",

            depth: {
                enable: this.#regl.prop("depthEnable"),
                func: this.#regl.prop("depthFunc"),
                mask: false,
            },

            vert: `
            precision highp float;

            attribute vec3 position;

            uniform mat4 projection;
            uniform mat4 view;

            void main() {
                gl_Position = projection * view * vec4(position, 1.0);
            }
            `,

            frag: `
            precision highp float;

            uniform vec3 color;

            void main() {
                gl_FragColor = vec4(color, 1.0);
            }
            `,
        });
    }

    #destroyMapDataResources() {
        if (!this.#mapData) return;

        console.log("destroying GPU side instance buffers");
        this.#mapData.translateBuffer.destroy();
        this.#mapData.scaleBuffer.destroy();
        this.#mapData.rotationBuffer.destroy();
        this.#mapData.instanceTypeBuffer.destroy();

        console.log("nulling mapData");
        this.#mapData = null; // gets rid of all color properties and lightvector
    }

    #updatePlatformInstanceArrays(index, platform, style) {
        // Add/Update a single platform within the 4 CPU side instance data arrays
        // Returns "true" if something actually changed
        const mapData = this.#mapData;
        const indexTimes3 = index * 3;

        const translateX = platform.x;
        const translateY = -style.platformHeight / 2 + (platform.wall ? style.wallHeight / 2 : 0);
        const translateZ = platform.y;

        const scaleX = platform.width;
        const scaleY = style.platformHeight + (platform.wall ? style.wallHeight : 0);
        const scaleZ = platform.height;

        const rotation = (-platform.angle * Math.PI) / 180; // idk why negative really

        let type = 0; // 0 = platform (default)
        if (platform.wall) {
            type = 1;
        } else if (platform.endzone) {
            type = 2;
        }

        let changed = false;

        // X index
        if (mapData.translateData[indexTimes3] !== Math.fround(translateX)) {
            mapData.translateData[indexTimes3] = translateX;
            changed = true;
        }
        // Y index (up down vertical)
        if (mapData.translateData[indexTimes3 + 1] !== Math.fround(translateY)) {
            mapData.translateData[indexTimes3 + 1] = translateY;
            changed = true;
        }
        // Z index
        if (mapData.translateData[indexTimes3 + 2] !== Math.fround(translateZ)) {
            mapData.translateData[indexTimes3 + 2] = translateZ;
            changed = true;
        }

        // scale X
        if (mapData.scaleData[indexTimes3] !== Math.fround(scaleX)) {
            mapData.scaleData[indexTimes3] = scaleX;
            changed = true;
        }
        // scale Y
        if (mapData.scaleData[indexTimes3 + 1] !== Math.fround(scaleY)) {
            mapData.scaleData[indexTimes3 + 1] = scaleY;
            changed = true;
        }
        // scale Z
        if (mapData.scaleData[indexTimes3 + 2] !== Math.fround(scaleZ)) {
            mapData.scaleData[indexTimes3 + 2] = scaleZ;
            changed = true;
        }

        // rotation
        if (mapData.rotationData[index] !== Math.fround(rotation)) {
            mapData.rotationData[index] = rotation;
            changed = true;
        }

        // platform type
        if (mapData.instanceTypeData[index] !== type) {
            mapData.instanceTypeData[index] = type;
            changed = true;
        }

        return changed;
    }

    #seedGroundInstanceArrays(style) {
        // Add/Update the ground's cube to the 4 CPU side instance arrays
        // style.platform height is needed to determine how far down below 0 the ground needs to be placed on Y axis
        const mapData = this.#mapData;
        const index = mapData.groundIndex;
        const indexTimes3 = index * 3;

        // translation
        mapData.translateData[indexTimes3] = 0;
        mapData.translateData[indexTimes3 + 1] = -0.5 - style.platformHeight; // -0.5 since cubes origin is at its center;
        mapData.translateData[indexTimes3 + 2] = 0;

        // scale
        mapData.scaleData[indexTimes3] = 1000;
        mapData.scaleData[indexTimes3 + 1] = 1;
        mapData.scaleData[indexTimes3 + 2] = 1000;

        // rotation -- always 0 for ground
        mapData.rotationData[index] = 0;

        // type of platform -- always 3 for ground
        mapData.instanceTypeData[index] = 3;
    }

    // Used to seed initial CPU-side instance arrays. Combines updatePlatformInstanceArrays and seedGroundInstanceArrays
    #populateCpuInstanceArrays(mapDataObject) {
        const style = mapDataObject.style;
        const platforms = mapDataObject.platforms;

        for (let i = 0; i < platforms.length; i++) {
            this.#updatePlatformInstanceArrays(i, platforms[i], style);
        }

        this.#seedGroundInstanceArrays(style);

        // Add static player data (scale and instance type)
        const playerIndex = this.#mapData.playerIndex;
        const playerIndexTimes3 = playerIndex * 3;
        this.#mapData.scaleData[playerIndexTimes3] = PLAYER_SIZE;
        this.#mapData.scaleData[playerIndexTimes3 + 1] = PLAYER_SIZE;
        this.#mapData.scaleData[playerIndexTimes3 + 2] = PLAYER_SIZE;
        this.#mapData.instanceTypeData[playerIndex] = 4;
    }

    #updateInstanceBuffersWithinRange(start, end) {
        // update specified sub-section of data within the 4 GPU buffers
        // end param is "exclusive"
        // Offsets passed to subdata are in bytes (4 bytes per float).

        // The translateBuffer and scaleBuffer store 3 floats per instance (x, y, z),
        // so convert instance indices to float indices.
        const mapData = this.#mapData;
        const start3 = start * 3;
        const end3 = end * 3;

        // Each float is 4 bytes, so the byte offset is the float index * 4.
        // .subdata(data, byteOffset) copies data from the CPU arrays into the GPU buffer starting at byteOffset.
        mapData.translateBuffer.subdata(mapData.translateData.subarray(start3, end3), start3 * 4);
        mapData.scaleBuffer.subdata(mapData.scaleData.subarray(start3, end3), start3 * 4);
        mapData.rotationBuffer.subdata(mapData.rotationData.subarray(start, end), start * 4);
        mapData.instanceTypeBuffer.subdata(mapData.instanceTypeData.subarray(start, end), start * 4);
    }

    #updatePlayerInstanceArraysAndBuffers(playerX, playerY, playerZ, playerAngleRad) {
        const playerIndex = this.#mapData.playerIndex;
        const playerIndexTimes3 = playerIndex * 3;

        // Update CPU Side Data
        this.#mapData.translateData[playerIndexTimes3] = playerX;
        this.#mapData.translateData[playerIndexTimes3 + 1] = playerY + PLAYER_SIZE / 2;
        this.#mapData.translateData[playerIndexTimes3 + 2] = playerZ;
        this.#mapData.rotationData[playerIndex] = -playerAngleRad;

        // Upload to GPU
        // .subdata(data, byteOffset) copies data from the CPU arrays into the GPU buffer starting at byteOffset.
        this.#mapData.translateBuffer.subdata(this.#mapData.translateData.subarray(playerIndexTimes3, playerIndexTimes3 + 3), playerIndexTimes3 * 4); // 4 because each float is 4 bytes
        this.#mapData.rotationBuffer.subdata(this.#mapData.rotationData.subarray(playerIndex, playerIndex + 1), playerIndex * 4);
    }

    // called to keep ground in camera's view
    #syncGroundInstanceArraysAndBuffersWithCamera(style) {
        const mapData = this.#mapData;
        const index = mapData.groundIndex;
        const indexTimes3 = index * 3;

        const groundTopY = -style.platformHeight;

        // Small extra margin around camera's view for safety.
        const scaleX = 2 * (this.#halfX + GROUND_VIEW_SAFETY_MARGIN);
        const scaleZ = 2 * (this.#halfZ + GROUND_VIEW_SAFETY_MARGIN);

        // Update CPU Side Data Arrays
        // Ground cube's top should sit at groundTopY
        mapData.translateData[indexTimes3] = this.#camera.x;
        mapData.translateData[indexTimes3 + 1] = groundTopY - 0.5; // 0.5 to get top of the cube at groundTopY
        mapData.translateData[indexTimes3 + 2] = this.#camera.z + groundTopY; // 45deg view means ground needs to be shifted

        mapData.scaleData[indexTimes3] = scaleX;
        // skip y scale -- it doesnt change
        mapData.scaleData[indexTimes3 + 2] = scaleZ;

        // Upload to GPU buffers
        // .subdata(data, byteOffset) copies data from the CPU arrays into the GPU buffer starting at byteOffset.
        mapData.translateBuffer.subdata(mapData.translateData.subarray(indexTimes3, indexTimes3 + 3), indexTimes3 * 4); // 4 because each float is 4 bytes
        mapData.scaleBuffer.subdata(mapData.scaleData.subarray(indexTimes3, indexTimes3 + 3), indexTimes3 * 4);
    }

    #updateMapStyle(style) {
        // Updates colors and lighting WITHOUT recreating buffers. Returns true if a
        // height changed, since that also changes EVERY platform's transform.
        const mapData = this.#mapData;
        const previous = mapData.style;

        const heightsChanged = previous.platformHeight !== style.platformHeight || previous.wallHeight !== style.wallHeight;

        if (previous.ambientLight !== style.ambientLight) mapData.ambientLight = parseRGB(style.ambientLight);
        if (previous.backgroundColor !== style.backgroundColor) mapData.backgroundColor = parseRGB(style.backgroundColor);
        if (previous.directLight !== style.directLight) mapData.directLight = parseRGB(style.directLight);
        if (previous.endZoneSideColor !== style.endZoneSideColor) mapData.endZoneSideColor = parseRGB(style.endZoneSideColor);
        if (previous.endZoneTopColor !== style.endZoneTopColor) mapData.endZoneTopColor = parseRGB(style.endZoneTopColor);
        if (previous.platformSideColor !== style.platformSideColor) mapData.platformSideColor = parseRGB(style.platformSideColor);
        if (previous.platformTopColor !== style.platformTopColor) mapData.platformTopColor = parseRGB(style.platformTopColor);
        if (previous.playerColor !== style.playerColor) mapData.playerColor = parseRGB(style.playerColor);
        if (previous.wallSideColor !== style.wallSideColor) mapData.wallSideColor = parseRGB(style.wallSideColor);
        if (previous.wallTopColor !== style.wallTopColor) mapData.wallTopColor = parseRGB(style.wallTopColor);

        if (previous.lightDirection !== style.lightDirection || previous.lightPitch !== style.lightPitch) {
            const newLightVector = getLightVector(style.lightDirection, style.lightPitch);
            // Keep the same array instance: it is registered in the regl context.
            mapData.lightVector[0] = newLightVector[0];
            mapData.lightVector[1] = newLightVector[1];
            mapData.lightVector[2] = newLightVector[2];
        }

        Object.assign(previous, style);

        return heightsChanged;
    }

    #updateHalfGroundExtents() {
        // update the half-extents (in world units) of the visible ground rectangle that is visible in the camera
        const half = this.#camera.zoom * 0.5;

        if (this.#aspectRatio < 1) {
            this.#halfX = half * this.#aspectRatio;
            this.#halfZ = half;
        } else {
            this.#halfX = half;
            this.#halfZ = half / this.#aspectRatio;
        }
    }

    #updateLightMatrices(yMin, yMax) {
        // UPDATE LIGHT VIEW
        // Light view from a FIXED origin so the shadow map can be texel-snapped
        const lightVector = this.#mapData.lightVector;
        const lightIsVertical = Math.abs(lightVector[1]) > 0.999;

        mat4_lookAt(
            // Output Matrix
            this.#lightView,
            // light POSITION
            0,
            0,
            0,
            // light Direction Vector (where to look)
            lightVector[0],
            lightVector[1],
            lightVector[2],
            // Up Vector. Swap with alternative up vector when light vector comes close to vertical
            0,
            lightIsVertical ? 0 : 1,
            lightIsVertical ? -1 : 0,
        );

        // Project the 8 corners of the visible world box into light space (column-major) idk what column major means...
        let minX = Infinity,
            maxX = -Infinity;
        let minY = Infinity,
            maxY = -Infinity;
        let minZ = Infinity,
            maxZ = -Infinity;

        // Visit all 8 corners of the box.
        // Each bit of cornerIndex selects one of the two sides on an axis:
        // bit 0: low/high Y, bit 1: left/right X, bit 2: near/far Z.
        for (let cornerIndex = 0; cornerIndex < 8; cornerIndex++) {
            const isUpperY = (cornerIndex & 1) !== 0;
            const isPositiveX = (cornerIndex & 2) !== 0;
            const isPositiveZ = (cornerIndex & 4) !== 0;

            const worldY = isUpperY ? yMax : yMin;
            const worldX = this.#camera.x + (isPositiveX ? this.#halfX : -this.#halfX);

            // With the 45° camera, height also shifts the corner along Z.
            const worldZ = this.#camera.z + worldY + (isPositiveZ ? this.#halfZ : -this.#halfZ);

            // Transform this corner into view space.
            const viewX = this.#lightView[0] * worldX + this.#lightView[4] * worldY + this.#lightView[8] * worldZ + this.#lightView[12];

            const viewY = this.#lightView[1] * worldX + this.#lightView[5] * worldY + this.#lightView[9] * worldZ + this.#lightView[13];

            const viewZ = this.#lightView[2] * worldX + this.#lightView[6] * worldY + this.#lightView[10] * worldZ + this.#lightView[14];

            // Expand the view-space bounds to include this corner.
            minX = Math.min(minX, viewX);
            maxX = Math.max(maxX, viewX);
            minY = Math.min(minY, viewY);
            maxY = Math.max(maxY, viewY);
            minZ = Math.min(minZ, viewZ);
            maxZ = Math.max(maxZ, viewZ);
        }

        // Square bounds (for uniform texels) + 2 texels of padding per side for 3x3 Percentage-closer filtering (PCF)
        const size = Math.max(maxX - minX, maxY - minY) * (1 + 4 / this.#SHADOW_RES); // choose the largest bound (either x or y) and multiply it larger for padding
        const texel = size / this.#SHADOW_RES;

        // Snap the center to whole texels so shadows don't swim while panning (unnessasary really... i dont mind a little swim)
        const centerX = Math.round(((minX + maxX) * 0.5) / texel) * texel;
        const centerY = Math.round(((minY + maxY) * 0.5) / texel) * texel;
        const half = size * 0.5;

        // Shadow casters between the sun and the visible area: anything in the [yMin, yMax]
        // slab can cast a shadow, so extend the near plane toward the light by that reach of the shadows.
        const reach = (yMax - yMin) / Math.max(Math.abs(this.#mapData.lightVector[1]), 0.1);
        const near = -(maxZ + reach); // view space looks down -z
        const far = -minZ + 1;

        mat4_ortho(this.#lightProjection, centerX - half, centerX + half, centerY - half, centerY + half, near, far);

        // Bias scales with texel size, so it behaves the same at every zoom
        this.#shadowNormalOffset = texel * 1.5; // world units
        this.#shadowDepthBias = (texel * 0.5) / (far - near); // depth is linear in ortho projection
    }

    #updateCameraProjection(yBottom, yTop) {
        // UPDATE CAMERA PROJECTION
        // Make sure this.#updateHalfGroundExtents has already been called this frame

        const marginHalfZ = this.#halfZ + GROUND_VIEW_SAFETY_MARGIN;
        const depthOffset = CAMERA_EYE_HEIGHT + CAMERA_EYE_Z_OFFSET; // 20

        // View-space depth extremes over the visible world slab
        const minViewZ = (2 * yBottom - marginHalfZ - depthOffset) * Math.SQRT1_2;
        const maxViewZ = (2 * yTop + marginHalfZ - depthOffset) * Math.SQRT1_2;

        const near = -maxViewZ - GROUND_VIEW_SAFETY_MARGIN;
        const far = -minViewZ - GROUND_VIEW_SAFETY_MARGIN;

        // Military Orthographic projection for a 45° top-down camera.
        // The longer screen side always shows exactly `zoom` world units.
        // The shorter side shows zoom * (shorterSide / longerSide) world units.
        // X bounds are always in world units, so no extra scaling is needed.
        // Y bounds are in view space. The camera is pitched 45°, so a ground
        // distance along z appears shortened by 1/√2. Dividing the bounds by √2
        // converts world-z units to view units, so the ground is not stretched.
        mat4_ortho(
            this.#projection, // array to write to / update
            // WIDTH
            -this.#halfX,
            this.#halfX,
            // HEIGHT
            -this.#halfZ / Math.SQRT2,
            this.#halfZ / Math.SQRT2,
            // these near and far planes should be calculated intentionaly. Fix
            near,
            far,
        );
    }

    setEditorMode(enabled) {
        // In editor mode instance matrices are flagged as frequently updated, and instance buffers get spare capacity.
        // Takes effect for instance meshes created from now on, so call it before setMapData. TRUE? KILL?
        this.editorMode = enabled;
        this.#selectionOutlineDirty = true;
        this.#mapEditorUiMeshDirty = true;
    }

    setOverlayColor(colorRgbString) {
        // takes in "rgb(24, 244, 10)" strings
        // sets color used by GPU rendered overlays / UI
        this.#overlayColor = parseRGB(colorRgbString); // convert rgb string to normalized rgb array
    }

    setSelectedPlatforms(indices) {
        // Platform indices to outline in the editor.
        const next = indices || [];

        if (next.length === this.#selectedPlatforms.length) {
            let same = true;
            for (let i = 0; i < next.length; i++) {
                if (next[i] !== this.#selectedPlatforms[i]) {
                    same = false;
                    break;
                }
            }
            if (same) return;
        }

        this.#selectedPlatforms = next;
        this.#selectionOutlineDirty = true;
    }

    setSelectedCheckpointParts(parts) {
        // Determines if the current renderer checkpoint data is dirty based on new data passed by map editor.
        // This will be KILLED in the future once MapEditor directly reports dirty data
        // Selected checkpoint handles: { checkpointIndex, part } where part is 1=trigger1, 2=trigger2, 3=respawn.
        const next = parts || [];

        if (next.length === this.#selectedCheckpointParts.length) {
            let same = true;
            for (let i = 0; i < next.length; i++) {
                const a = this.#selectedCheckpointParts[i];
                const b = next[i];
                if (a.checkpointIndex !== b.checkpointIndex || a.part !== b.part) {
                    same = false;
                    break;
                }
            }
            if (same) return;
        }

        this.#selectedCheckpointParts = next;
        this.#mapEditorUiMeshDirty = true;
    }

    #getInstanceCorners(index) {
        // 8 world-space corners of the instance cube, matching the shader's
        // model matrix: translate * rotateY(rotation) * scale.
        const mapData = this.#mapData;
        const indexTimes3 = index * 3;

        const translateX = mapData.translateData[indexTimes3];
        const translateY = mapData.translateData[indexTimes3 + 1];
        const translateZ = mapData.translateData[indexTimes3 + 2];

        const scaleX = mapData.scaleData[indexTimes3];
        const scaleY = mapData.scaleData[indexTimes3 + 1];
        const scaleZ = mapData.scaleData[indexTimes3 + 2];

        const rotation = mapData.rotationData[index];
        const cos = Math.cos(rotation);
        const sin = Math.sin(rotation);

        const corners = new Float64Array(24);
        let offset = 0;

        for (let sy = -0.5; sy <= 0.5; sy += 1) {
            for (let sz = -0.5; sz <= 0.5; sz += 1) {
                for (let sx = -0.5; sx <= 0.5; sx += 1) {
                    const localX = sx * scaleX;
                    const localY = sy * scaleY;
                    const localZ = sz * scaleZ;

                    // Same rotation as the shader: x' = c*x + s*z, z' = -s*x + c*z
                    corners[offset++] = translateX + cos * localX + sin * localZ;
                    corners[offset++] = translateY + localY;
                    corners[offset++] = translateZ - sin * localX + cos * localZ;
                }
            }
        }

        return corners;
    }

    #addPlatformSelectionOutlineToMesh(mesh, hull, strokePx, worldPerPixel) {
        // Expand a convex screen-space polygon outward and emit a quad strip
        // around its edge. Using a mitered offset keeps the ring an even width.
        const count = hull.length;
        if (count < 3) return;

        // figures out which direction the hull is winding. Called the "shoelace formula"
        let doubleArea = 0;
        for (let i = 0; i < count; i++) {
            const next = (i + 1) % count;
            doubleArea += hull[i].x * hull[next].y - hull[next].x * hull[i].y;
        }
        const winding = doubleArea >= 0 ? 1 : -1;

        // get outward unit normal for each edge.
        const normalX = new Float64Array(count);
        const normalY = new Float64Array(count);

        for (let i = 0; i < count; i++) {
            const next = (i + 1) % count;
            const edgeX = hull[next].x - hull[i].x;
            const edgeY = hull[next].y - hull[i].y;
            const length = Math.hypot(edgeX, edgeY);

            if (length === 0) continue;

            normalX[i] = (winding * edgeY) / length;
            normalY[i] = (winding * -edgeX) / length;
        }

        // Offset each corner along the miter direction.
        const offsetX = new Float64Array(count);
        const offsetY = new Float64Array(count);

        for (let i = 0; i < count; i++) {
            const previous = (i - 1 + count) % count;

            let miterX = normalX[previous] + normalX[i];
            let miterY = normalY[previous] + normalY[i];
            const miterLength = Math.hypot(miterX, miterY);

            if (miterLength < 1e-6) {
                // Opposite normals (a spike): fall back to this edge's normal.
                miterX = normalX[i];
                miterY = normalY[i];
            } else {
                miterX /= miterLength;
                miterY /= miterLength;
            }

            // Miter length = stroke / cos(half angle). Clamp spikes at sharp corners.
            const denominator = Math.max(miterX * normalX[i] + miterY * normalY[i], 0.25);
            const distance = strokePx / denominator;

            offsetX[i] = hull[i].x + miterX * distance;
            offsetY[i] = hull[i].y + miterY * distance;
        }

        // Screen (pixels, y down) -> world ground plane (y = 0).
        const cameraX = this.#camera.x;
        const cameraZ = this.#camera.z;

        for (let i = 0; i < count; i++) {
            const next = (i + 1) % count;

            const innerAX = cameraX + hull[i].x * worldPerPixel;
            const innerAZ = cameraZ + hull[i].y * worldPerPixel;
            const innerBX = cameraX + hull[next].x * worldPerPixel;
            const innerBZ = cameraZ + hull[next].y * worldPerPixel;

            const outerAX = cameraX + offsetX[i] * worldPerPixel;
            const outerAZ = cameraZ + offsetY[i] * worldPerPixel;
            const outerBX = cameraX + offsetX[next] * worldPerPixel;
            const outerBZ = cameraZ + offsetY[next] * worldPerPixel;

            // Two triangles per edge. Culling is disabled by the draw command.
            mesh.push(innerAX, 0, innerAZ);
            mesh.push(innerBX, 0, innerBZ);
            mesh.push(outerBX, 0, outerBZ);

            mesh.push(innerAX, 0, innerAZ);
            mesh.push(outerBX, 0, outerBZ);
            mesh.push(outerAX, 0, outerAZ);
        }
    }

    #updateSelectionOutlineGeometry() {
        const mesh = this.#selectionMesh;
        mesh.begin();

        this.#lastOutlineZoom = this.#camera.zoom;
        this.#lastOutlineCanvasWidth = this.#canvas.width;
        this.#lastOutlineCanvasHeight = this.#canvas.height;

        if (this.#selectedPlatforms.length > 0) {
            const screenScale = Math.max(this.#canvas.width, this.#canvas.height) / this.#camera.zoom;
            const worldPerPixel = 1 / screenScale;

            const cameraX = this.#camera.x;
            const cameraZ = this.#camera.z;

            for (const index of this.#selectedPlatforms) {
                const corners = this.#getInstanceCorners(index);
                const points = [];

                for (let i = 0; i < corners.length; i += 3) {
                    points.push({
                        x: (corners[i] - cameraX) * screenScale,
                        y: (corners[i + 2] - cameraZ - corners[i + 1]) * screenScale,
                    });
                }

                const hull = convexHull(points);
                this.#addPlatformSelectionOutlineToMesh(mesh, hull, PLATFORM_SELECTION_LINE_THICKNESS_PX, worldPerPixel);
            }
        }

        mesh.upload();
        this.#selectionOutlineDirty = false;
    }

    #syncSelectionOutlineGeometry() {
        if (
            this.#selectionOutlineDirty ||
            this.#lastOutlineZoom !== this.#camera.zoom ||
            this.#lastOutlineCanvasWidth !== this.#canvas.width ||
            this.#lastOutlineCanvasHeight !== this.#canvas.height
        ) {
            this.#updateSelectionOutlineGeometry();
        }
    }

    // Determines whether renderer's checkpoint data needs to be updated
    // by comparing all the data. Eventually this should be replaced by
    // MapEditor reporting its own dirty data. FIX
    #syncCheckpointLines(checkpoints) {
        const next = checkpoints || [];
        let changed = next.length !== this.#checkpointData.length;

        if (!changed) {
            for (let i = 0; i < next.length; i++) {
                const a = this.#checkpointData[i];
                const b = next[i];
                if (
                    a.triggerX1 !== b.triggerX1 ||
                    a.triggerY1 !== b.triggerY1 ||
                    a.triggerX2 !== b.triggerX2 ||
                    a.triggerY2 !== b.triggerY2 ||
                    a.x !== b.x ||
                    a.y !== b.y ||
                    a.angle !== b.angle
                ) {
                    changed = true;
                    break;
                }
            }
        }

        if (!changed) return;

        this.#checkpointData = next.map((cp) => ({
            triggerX1: cp.triggerX1,
            triggerY1: cp.triggerY1,
            triggerX2: cp.triggerX2,
            triggerY2: cp.triggerY2,
            x: cp.x,
            y: cp.y,
            angle: cp.angle,
        }));
        this.#checkpointLineDirty = true;
        this.#mapEditorUiMeshDirty = true;
    }

    #addCircleToMesh(mesh, x, y, z, radius, segments) {
        for (let i = 0; i < segments; i++) {
            const a0 = (i / segments) * Math.PI * 2;
            const a1 = ((i + 1) / segments) * Math.PI * 2;
            mesh.push(x, y, z);
            mesh.push(x + Math.cos(a0) * radius, y, z + Math.sin(a0) * radius);
            mesh.push(x + Math.cos(a1) * radius, y, z + Math.sin(a1) * radius);
        }
    }

    #addSelectionRingToMesh(mesh, x, y, z, innerRadius, outerRadius, segments) {
        for (let i = 0; i < segments; i++) {
            const a0 = (i / segments) * Math.PI * 2;
            const a1 = ((i + 1) / segments) * Math.PI * 2;
            const c0 = Math.cos(a0);
            const s0 = Math.sin(a0);
            const c1 = Math.cos(a1);
            const s1 = Math.sin(a1);

            const ix0 = x + c0 * innerRadius;
            const iz0 = z + s0 * innerRadius;
            const ox0 = x + c0 * outerRadius;
            const oz0 = z + s0 * outerRadius;
            const ix1 = x + c1 * innerRadius;
            const iz1 = z + s1 * innerRadius;
            const ox1 = x + c1 * outerRadius;
            const oz1 = z + s1 * outerRadius;

            mesh.push(ix0, y, iz0);
            mesh.push(ox0, y, oz0);
            mesh.push(ox1, y, oz1);

            mesh.push(ix0, y, iz0);
            mesh.push(ox1, y, oz1);
            mesh.push(ix1, y, iz1);
        }
    }

    #addLineQuadToMesh(mesh, x1, y1, z1, x2, y2, z2, lineWidth) {
        // Thin quad between two points to represents a line. Horizontal and diagonal lines
        // are widened within the XZ plane. Vertical lines are widened along X plane.
        const distanceX = x2 - x1;
        const distanceY = y2 - y1;
        const distanceZ = z2 - z1;
        if (Math.hypot(distanceX, distanceY, distanceZ) === 0) return;

        const half = lineWidth * 0.5;
        const horizontalLength = Math.hypot(distanceX, distanceZ);

        let px,
            py = 0,
            pz = 0;
        if (horizontalLength < 0.001) {
            // Vertical line. The sign follows distanceY to keep the original winding.
            px = distanceY < 0 ? -half : half;
        } else {
            // Perpendicular to the line within the XZ plane.
            px = (-distanceZ / horizontalLength) * half;
            pz = (distanceX / horizontalLength) * half;
        }

        mesh.push(x1 - px, y1 - py, z1 - pz);
        mesh.push(x1 + px, y1 + py, z1 + pz);
        mesh.push(x2 + px, y2 + py, z2 + pz);

        mesh.push(x1 - px, y1 - py, z1 - pz);
        mesh.push(x2 + px, y2 + py, z2 + pz);
        mesh.push(x2 - px, y2 - py, z2 - pz);
    }

    #addPlayerWireframeToMesh(mesh, x, y, z, angleRad, lineWidth) {
        // uses addLineQuadToMesh
        // Full 3D wireframe of the player's 8 cube corners (plus facing arrow).
        const cos = Math.cos(angleRad);
        const sin = Math.sin(angleRad);
        const half = PLAYER_SIZE / 2;

        const localCorners = [
            [-half, 0, -half],
            [half, 0, -half],
            [half, 0, half],
            [-half, 0, half],
            [-half, PLAYER_SIZE, -half],
            [half, PLAYER_SIZE, -half],
            [half, PLAYER_SIZE, half],
            [-half, PLAYER_SIZE, half],
        ];
        const corners = localCorners.map(([lx, ly, lz]) => ({
            x: x + cos * lx - sin * lz,
            y: y + ly,
            z: z + sin * lx + cos * lz,
        }));

        const edges = [
            [0, 1],
            [1, 2],
            [2, 3],
            [3, 0],
            [4, 5],
            [5, 6],
            [6, 7],
            [7, 4],
            [0, 4],
            [1, 5],
            [2, 6],
            [3, 7],
        ];
        for (const [a, b] of edges) {
            const start = corners[a];
            const end = corners[b];
            this.#addLineQuadToMesh(mesh, start.x, start.y, start.z, end.x, end.y, end.z, lineWidth);
        }

        // Facing arrow on the wireframe's top face.
        const arrow = [
            { x: 8, z: 0 },
            { x: -5, z: -7.5 },
            { x: -5, z: 7.5 },
        ].map((p) => ({
            x: x + cos * p.x - sin * p.z,
            y: y + PLAYER_SIZE + PLAYER_ARROW_LIFT,
            z: z + sin * p.x + cos * p.z,
        }));
        for (let i = 0; i < 3; i++) {
            const next = (i + 1) % 3;
            this.#addLineQuadToMesh(mesh, arrow[i].x, arrow[i].y, arrow[i].z, arrow[next].x, arrow[next].y, arrow[next].z, lineWidth);
        }
    }

    #updatePlayerOcclusionWireframeMesh(playerX, playerY, playerZ, playerAngleRad) {
        const mesh = this.#playerOcclusionWireframeMesh;
        mesh.begin();

        this.#addPlayerWireframeToMesh(mesh, playerX, playerY, playerZ, playerAngleRad, CHECKPOINT_RESPAWN_WIREFRAME_WIDTH);

        mesh.upload();
    }

    #updateCheckpointLineUiMesh() {
        const mesh = this.#checkpointLineMesh;
        mesh.begin(); // sets vertexCount to 0 which makes pushes() overwrite data starting at 0

        for (const cp of this.#checkpointData) {
            this.#addLineQuadToMesh(
                mesh,
                cp.triggerX1,
                CHECKPOINT_LINE_Y,
                cp.triggerY1,
                cp.triggerX2,
                CHECKPOINT_LINE_Y,
                cp.triggerY2,
                CHECKPOINT_LINE_WIDTH,
            );
        }

        mesh.upload();
        this.#checkpointLineDirty = false;
    }

    #updateMapEditorUiMesh() {
        this.#mapEditorUiMesh.begin();

        if (this.#checkpointData.length > 0) {
            for (let i = 0; i < this.#checkpointData.length; i++) {
                const cp = this.#checkpointData[i];

                // connector lines, respawn marker, control points
                this.#addLineQuadToMesh(
                    this.#mapEditorUiMesh,
                    cp.triggerX1,
                    CHECKPOINT_LINE_Y,
                    cp.triggerY1,
                    cp.x,
                    CHECKPOINT_LINE_Y,
                    cp.y,
                    CHECKPOINT_CONNECTOR_WIDTH,
                );
                this.#addLineQuadToMesh(
                    this.#mapEditorUiMesh,
                    cp.triggerX2,
                    CHECKPOINT_LINE_Y,
                    cp.triggerY2,
                    cp.x,
                    CHECKPOINT_LINE_Y,
                    cp.y,
                    CHECKPOINT_CONNECTOR_WIDTH,
                );

                this.#addPlayerWireframeToMesh(
                    this.#mapEditorUiMesh,
                    cp.x,
                    CHECKPOINT_LINE_Y,
                    cp.y,
                    (cp.angle * Math.PI) / 180,
                    CHECKPOINT_RESPAWN_WIREFRAME_WIDTH,
                );

                this.#addCircleToMesh(
                    this.#mapEditorUiMesh,
                    cp.triggerX1,
                    CHECKPOINT_LINE_Y,
                    cp.triggerY1,
                    CHECKPOINT_CONTROL_RADIUS,
                    CHECKPOINT_CONTROL_SEGMENTS,
                );
                this.#addCircleToMesh(
                    this.#mapEditorUiMesh,
                    cp.triggerX2,
                    CHECKPOINT_LINE_Y,
                    cp.triggerY2,
                    CHECKPOINT_CONTROL_RADIUS,
                    CHECKPOINT_CONTROL_SEGMENTS,
                );
            }

            // selection feedback rings
            for (const selected of this.#selectedCheckpointParts) {
                const cp = this.#checkpointData[selected.checkpointIndex];
                if (!cp) continue;
                if (selected.part === 1) {
                    // addSelectionRingToMesh(mesh, x, y, z, innerRadius, outerRadius, segments)
                    this.#addSelectionRingToMesh(
                        this.#mapEditorUiMesh,
                        cp.triggerX1,
                        CHECKPOINT_LINE_Y,
                        cp.triggerY1,
                        CHECKPOINT_CONTROL_RADIUS * 1.75,
                        CHECKPOINT_CONTROL_RADIUS * 1.75 + CHECKPOINT_SELECTION_LINE_THICKNESS,
                        CHECKPOINT_CONTROL_SEGMENTS,
                    );
                } else if (selected.part === 2) {
                    this.#addSelectionRingToMesh(
                        this.#mapEditorUiMesh,
                        cp.triggerX2,
                        CHECKPOINT_LINE_Y,
                        cp.triggerY2,
                        CHECKPOINT_CONTROL_RADIUS * 1.75,
                        CHECKPOINT_CONTROL_RADIUS * 1.75 + CHECKPOINT_SELECTION_LINE_THICKNESS,
                        CHECKPOINT_CONTROL_SEGMENTS,
                    );
                } else if (selected.part === 3) {
                    // respawn wireframe selected (draw ring around base)
                    this.#addSelectionRingToMesh(
                        this.#mapEditorUiMesh,
                        cp.x,
                        CHECKPOINT_LINE_Y,
                        cp.y,
                        (PLAYER_SIZE / 2) * 2,
                        (PLAYER_SIZE / 2) * 2 + PLAYERSTART_SELECTION_LINE_THICKNESS,
                        24,
                    );
                }
            }
        }

        this.#mapEditorUiMesh.upload();
        this.#mapEditorUiMeshDirty = false;
    }

    setMapData(mapDataObject) {
        // parses platform and style data from mapDataObject in this.#mapData

        this.#destroyMapDataResources();

        const style = mapDataObject.style;
        const platformCount = mapDataObject.platforms.length;
        const playerIndex = platformCount; // index starts at 0. That's why there's no +1 here
        const groundIndex = platformCount + 1;
        const instanceCount = platformCount + 2; // platforms + ground + player
        const shadowCasterCount = platformCount + 1; // platforms + player but NO GROUND

        this.#mapData = {
            instanceCount,
            shadowCasterCount,
            platformCount,
            groundIndex,
            playerIndex,

            translateData: new Float32Array(instanceCount * 3),
            scaleData: new Float32Array(instanceCount * 3),
            rotationData: new Float32Array(instanceCount),
            instanceTypeData: new Float32Array(instanceCount),

            translateBuffer: null,
            scaleBuffer: null,
            rotationBuffer: null,
            instanceTypeBuffer: null,

            lightVector: getLightVector(style.lightDirection, style.lightPitch),

            ambientLight: parseRGB(style.ambientLight),
            backgroundColor: parseRGB(style.backgroundColor),
            directLight: parseRGB(style.directLight),
            endZoneSideColor: parseRGB(style.endZoneSideColor),
            endZoneTopColor: parseRGB(style.endZoneTopColor),
            platformSideColor: parseRGB(style.platformSideColor),
            platformTopColor: parseRGB(style.platformTopColor),
            playerColor: parseRGB(style.playerColor),
            wallSideColor: parseRGB(style.wallSideColor),
            wallTopColor: parseRGB(style.wallTopColor),

            // Snapshot of unparsed style (no parseRBG) used to detect style changes without re-parsing values every frame
            // Eventually this wont be needed because colors and light vectors will be stored in map data as the correct
            // format and wont need to be parsed at all. Kill Eventually
            style: { ...style },
        };

        // write all CPU-side arrays of instanced data
        this.#populateCpuInstanceArrays(mapDataObject);

        // Buffers were rebuilt, so selection geometry must be regenerated.
        this.#selectedPlatforms = [];
        this.#selectionOutlineDirty = true;
        this.#selectedCheckpointParts = [];
        this.#mapEditorUiMeshDirty = true;

        this.#syncCheckpointLines(mapDataObject.checkpoints);

        // assign GPU buffers
        this.#mapData.translateBuffer = this.#regl.buffer({ data: this.#mapData.translateData, usage: "dynamic" });
        this.#mapData.scaleBuffer = this.#regl.buffer(this.#mapData.scaleData);
        this.#mapData.rotationBuffer = this.#regl.buffer({ data: this.#mapData.rotationData, usage: "dynamic" });
        this.#mapData.instanceTypeBuffer = this.#regl.buffer(this.#mapData.instanceTypeData);
    }

    updateMapData(mapDataObject) {
        // Syncs the renderer with an updated Map object (usually from MapEditor)
        // detects changes platforms on the CPU and only changed instances are uploaded/revised in the buffers on the  GPU
        if (!this.#initialized) return;

        // No existing map data
        if (!this.#mapData) {
            this.setMapData(mapDataObject);
            return;
        }

        const platforms = mapDataObject.platforms;

        // Adding or removing platforms changes the instance count which requires buffers to be rebuilt
        if (platforms.length !== this.#mapData.platformCount) {
            this.setMapData(mapDataObject);
            return;
        }

        const heightsChanged = this.#updateMapStyle(mapDataObject.style);
        if (heightsChanged) this.#selectionOutlineDirty = true;

        this.#syncCheckpointLines(mapDataObject.checkpoints);

        let firstChanged = this.#mapData.platformCount; // starts at the end of the array and moves towards the start as changed items are found
        let lastChanged = -1; // starts at the start of the array and moves towards the end of the array as changed items are found

        // FIX
        // Instead of searching through all the platforms to figure out which have changed,
        // have MapEditor pass the info which ones have changed. It should already know

        for (let i = 0; i < platforms.length; i++) {
            if (this.#updatePlatformInstanceArrays(i, platforms[i], mapDataObject.style)) {
                // if this platform DOES need to get changed then updatePlatformInstanceArrays returns true the following runs vvv
                if (i < firstChanged) firstChanged = i;
                lastChanged = i;
            }
        }

        if (lastChanged >= firstChanged) {
            // only update a specific range within the GPU buffers, no need to rewrite them all
            this.#updateInstanceBuffersWithinRange(firstChanged, lastChanged + 1);

            // Rebuild the selection outline only if a selected platform moved or resized.
            if (!this.#selectionOutlineDirty) {
                for (const index of this.#selectedPlatforms) {
                    if (index >= firstChanged && index <= lastChanged) {
                        this.#selectionOutlineDirty = true;
                        break;
                    }
                }
            }
        }
    }

    setCameraPos(x, z, zoom) {
        this.#camera.x = x;
        this.#camera.z = z;
        this.#camera.zoom = zoom;
    }

    resize(width, height) {
        this.#canvas.width = width;
        this.#canvas.height = height;
        this.#aspectRatio = width / height;

        // tells regl to re-read canvas dimensions
        if (this.#regl) {
            this.#regl.poll();
        }
    }

    drawFrame(playerX, playerY, playerZ, playerAngleRad, showCheckpointLines = false) {
        this.#updateHalfGroundExtents();

        this.#syncGroundInstanceArraysAndBuffersWithCamera(this.#mapData.style);

        // Update lightView and lightProjection
        const yMin = -this.#mapData.style.platformHeight; // top of the ground
        const yMax = Math.max(this.#mapData.style.wallHeight, playerY + PLAYER_SIZE, 0); // top of walls or top of player, whichever is higher on y axis
        this.#updateLightMatrices(yMin, yMax);
        this.#updateCameraProjection(yMin, yMax); // could do yMin - 1 to include ground cubes bottom

        // UPDATE VIEW
        // Camera looks down at 45deg angle
        mat4_lookAt(
            // output matrix
            this.#view,
            // eye (camera position)
            this.#camera.x,
            CAMERA_EYE_HEIGHT,
            this.#camera.z + CAMERA_EYE_Z_OFFSET,
            // center (look at)
            this.#camera.x,
            0,
            this.#camera.z,
            // Up
            0,
            1,
            0,
        );

        this.#updatePlayerInstanceArraysAndBuffers(playerX, playerY, playerZ, playerAngleRad);

        if (GameMap.wallsToCheck.length > 0 || this.editorMode) {
            this.#updatePlayerOcclusionWireframeMesh(playerX, playerY, playerZ, playerAngleRad);
        }

        if (this.editorMode) {
            this.#syncSelectionOutlineGeometry();
        }

        const shouldDrawCheckpointLines = (this.editorMode || showCheckpointLines) && this.#checkpointData.length > 0;

        if (shouldDrawCheckpointLines && this.#checkpointLineDirty) {
            this.#updateCheckpointLineUiMesh();
        }

        const shouldDrawCheckpointEditor = this.editorMode && this.#checkpointData.length > 0;
        if (shouldDrawCheckpointEditor && this.#mapEditorUiMeshDirty) {
            this.#updateMapEditorUiMesh();
        }

        const mapDataProps = this.#drawCommandProps;
        // copy current map state into a REUSABLE object
        Object.assign(mapDataProps, this.#mapData);

        // add props that arent in mapData
        mapDataProps.lightView = this.#lightView;
        mapDataProps.lightProjection = this.#lightProjection;
        mapDataProps.projection = this.#projection;
        mapDataProps.view = this.#view;
        mapDataProps.shadowNormalOffset = this.#shadowNormalOffset;
        mapDataProps.shadowDepthBias = this.#shadowDepthBias;

        this.#arrowTranslate[0] = playerX;
        this.#arrowTranslate[1] = playerY + PLAYER_SIZE + PLAYER_ARROW_LIFT; // playerY is at base of player
        this.#arrowTranslate[2] = playerZ;
        mapDataProps.arrowTranslate = this.#arrowTranslate;
        mapDataProps.arrowRotation = -playerAngleRad;
        mapDataProps.arrowColor = this.#arrowColor;

        this.#globalScope(mapDataProps, () => {
            // Shadow pass (to shadow map)
            this.#regl.clear({ framebuffer: this.#shadowFrameBufferObject, depth: 1 });
            this.#drawInstancedCubesDepth(mapDataProps);

            // Color pass (main scene with shadows)
            this.#regl.clear({ color: mapDataProps.backgroundColor, depth: 1 });
            this.#drawInstancedCubes(mapDataProps);

            // Arrow goes last so it's not covered by the player's top face
            this.#drawPlayerArrow(mapDataProps);

            // Required props for drawFlatColor:
            // buffer, color, vertexCount, depthEnable, depthFunc
            mapDataProps.color = this.#overlayColor;

            // Player xray overlay
            // if (wallsToTest.length > 0) {
            if (GameMap.wallsToCheck.length > 0 || this.editorMode) {
                mapDataProps.buffer = this.#playerOcclusionWireframeMesh.buffer;
                mapDataProps.vertexCount = this.#playerOcclusionWireframeMesh.vertexCount;
                mapDataProps.depthEnable = true;
                mapDataProps.depthFunc = "greater";
                this.#drawFlatColor(mapDataProps);
            }

            // Checkpoint trigger lines
            // Can be drawn in editor or in normal map when debugText: true
            if (shouldDrawCheckpointLines && this.#checkpointLineMesh.vertexCount > 0) {
                mapDataProps.buffer = this.#checkpointLineMesh.buffer;
                mapDataProps.vertexCount = this.#checkpointLineMesh.vertexCount;
                mapDataProps.depthEnable = true;
                mapDataProps.depthFunc = "less";
                this.#drawFlatColor(mapDataProps);
            }

            // Editor-only checkpoint visuals: control points, connector lines, respawn markers, selection circles.
            if (shouldDrawCheckpointEditor && this.#mapEditorUiMesh.vertexCount > 0) {
                mapDataProps.buffer = this.#mapEditorUiMesh.buffer;
                mapDataProps.vertexCount = this.#mapEditorUiMesh.vertexCount;
                mapDataProps.depthEnable = true;
                mapDataProps.depthFunc = "less";
                this.#drawFlatColor(mapDataProps);
            }

            // Editor selection outline is an overlay, so it is drawn on top of everything.
            if (this.editorMode && this.#selectionMesh.vertexCount > 0) {
                mapDataProps.buffer = this.#selectionMesh.buffer;
                mapDataProps.vertexCount = this.#selectionMesh.vertexCount;
                mapDataProps.depthEnable = false;
                mapDataProps.depthFunc = "less";
                this.#drawFlatColor(mapDataProps);
            }
        });
    }

    destroy() {
        if (!this.#initialized) return;

        if (this.#selectionMesh) {
            this.#selectionMesh.destroy();
            this.#selectionMesh = null;
        }

        if (this.#checkpointLineMesh) {
            this.#checkpointLineMesh.destroy();
            this.#checkpointLineMesh = null;
        }

        if (this.#mapEditorUiMesh) {
            this.#mapEditorUiMesh.destroy();
            this.#mapEditorUiMesh = null;
        }

        if (this.#playerOcclusionWireframeMesh) {
            this.#playerOcclusionWireframeMesh.destroy();
            this.#playerOcclusionWireframeMesh = null;
        }

        if (this.#regl) {
            // this releases shaders, buffers, textures, FBOs, internal regl state, event listeners, and anything else owned by regl
            this.#regl.destroy();
            this.#regl = null;
        }

        this.#mapData = null;
        this.#shadowFrameBufferObject = null;
        this.#shadowMap = null;
        this.#positionBuffer = null;
        this.#normalBuffer = null;
        this.#cubeElements = null;
        this.#arrowPositionBuffer = null;
        this.#arrowColor = null;

        // null out commands
        this.#globalScope = null;
        this.#drawInstancedCubesDepth = null;
        this.#drawInstancedCubes = null;
        this.#drawPlayerArrow = null;
        this.#drawFlatColor = null;

        this.#initialized = false;
    }
}
