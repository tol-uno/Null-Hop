const MapEditor = {
    editorState: 0,
    // 0 = disabled
    // 1 = main map edit screen
    // 2 = platform edit menu
    // 3 = map color page
    // 4 = map settings page
    // 5 = paused for exit dialogs

    loadedMap: null,
    mapNameBeingEdited: null,
    scrollVelX: 0, // for smooth scrolling
    scrollVelY: 0,

    // 900 zoom means viewport is 900 map units wide on longest dimension
    // 5000 = zoomed out. 50 = zoomed in
    zoom: 900,
    startingZoom: 900,
    zoomVelocity: 0, // Positive zoomVel means momentum zooming in, negative is momentum zooming out.
    zoomVelocityAverager: new Averager(6),
    previousZoom: 1, // used for zoom velocity/momentum
    resizeDragVector: new Vector2D3D(0, 0), // reusable vector for platform resize dragging

    screen: {
        // where the view is located realative to the map origin
        x: 0, // x and y are the center of the view (the crosshair)
        y: 0, // if 0,0 the view is centered on the map origin. Origin is in the center of the screen

        width: 0, // this.zoom * (screenHeight > screenWidth ? screenWidth / screenHeight : 1)
        height: 0, // this.zoom * (screenHeight < screenWidth ?  screenHeight / screenWidth : 1)

        cornerX: this.x - this.width / 2, // these coords are the top left corner of the view screen
        cornerY: this.y - this.height / 2, // if they are 0,0 the origin of the map is in the top left corner

        // screen is updated in MapEditor.update()
    },

    scrollVelAveragerX: new Averager(10),
    scrollVelAveragerY: new Averager(10),

    renderedPlatforms: [],
    selectedElements: [], // platforms are their index, "playerStart" = playerStart, checkpoint items are each an array => 1st item is checkpoint index. 2nd is: 1=trigger1, 2=trigger2, 3=playerRespawn
    snapAmount: 2,
    multiSelect: false,
    dragSelect: false,
    dragSelectMarquee: {
        x: null, // Math.min(touch.startX, touch.x)
        y: null, // Math.min(touch.startY, touch.y)
        width: null, // Math.max(touch.startX, touch.x) - x
        height: null, // Math.max(touch.startY, touch.y) - y
    },
    // allows for showing selection border around platforms without adding them to selectedElements
    // keeps platforms seperate from ones already selected before dragSelect
    // Prevents moving the marqee off of an already selected platform and removing it from selectedElements
    // this array gets added to selectedElements on touchRelease
    marqueeSelectedElements: [],

    editQueue: [], // gets filled with QueueItems
    recordingEdit: false,

    cancelImport: null,

    initMap: async function (name) {
        if (name === -1) {
            // generate new map
            this.mapNameBeingEdited = null;

            this.loadedMap = {
                playerStart: {
                    x: 350,
                    y: 250,
                    angle: 0,
                },
                checkpoints: [],
                style: {
                    backgroundColor: "rgb(139,202,218)",
                    playerColor: "rgb(240,240,240)",
                    platformTopColor: "rgb(209,70,63)",
                    platformSideColor: "rgb(209,70,63)",
                    wallTopColor: "rgb(125,94,49)",
                    wallSideColor: "rgb(125,94,49)",
                    endZoneTopColor: "rgb(255,218,98)",
                    endZoneSideColor: "rgb(255,218,98)",
                    directLight: "rgb(89,89,89)",
                    ambientLight: "rgb(191,191,191)",
                    platformHeight: 25,
                    wallHeight: 50,
                    lightDirection: 180,
                    lightPitch: 45,
                },
                platforms: [
                    {
                        x: 350,
                        y: 60,
                        width: 100,
                        height: 100,
                        angle: 0,
                        endzone: 1,
                        wall: 0,
                    },
                    {
                        x: 350,
                        y: 250,
                        width: 100,
                        height: 100,
                        angle: 45,
                        endzone: 0,
                        wall: 0,
                    },
                ],
            };

            // calculates the initial hypotenuse angleRad and corners for each platform
            this.loadedMap.platforms.forEach((platform) => this.updatePlatformCorners(platform));
        } else if (name === -2) {
            // import map from users file system
            this.mapNameBeingEdited = null;

            // UPDATE THIS FUNCTION TO INCLUDE FUNCTIONALITY OF OLD btn_importMap_text BUTTON:
            // let mapPaste = prompt("Paste Map Data:");
            // if (mapPaste) {
            //     MapEditor.loadedMap = JSON.parse(mapPaste);
            // }

            try {
                this.loadedMap = await new Promise((resolve, reject) => {
                    const input = document.createElement("input");
                    input.type = "file";
                    input.accept = ".txt,.json";
                    input.style.display = "none";
                    document.body.appendChild(input);

                    let finished = false;

                    const cleanup = () => {
                        input.remove();
                    };

                    this.cancelImport = () => {
                        if (finished) return;
                        finished = true;
                        cleanup();
                        reject("Exited file selector");
                    };

                    input.addEventListener("change", async () => {
                        if (finished) return;
                        finished = true;

                        const file = input.files[0];
                        cleanup();

                        if (!file) {
                            reject("No file selected");
                            return;
                        }

                        try {
                            const text = await file.text();
                            resolve(JSON.parse(text));
                        } catch {
                            reject("Invalid file");
                        }
                    });

                    input.click();
                });
            } catch (err) {
                alert("Failed to load map: " + err);
                btn_mapEditor.func();
                return;
            }
        } else {
            // load existing map
            this.mapNameBeingEdited = name;
            const mapDataRaw = await readFile("device", "maps", name + ".json", "text");
            this.loadedMap = JSON.parse(mapDataRaw);
        }

        // switch to main MapEditor screen

        document.getElementById("webgl-canvas").classList.remove("hidden");

        UserInterface.switchToUiGroup(UserInterface.uiGroup_mapEditorInterface);
        UserInterface.determineButtonColor(this.loadedMap.style.backgroundColor);

        // Set up screen
        this.screen.x = this.loadedMap.playerStart.x;
        this.screen.y = this.loadedMap.playerStart.y;
        // because the larger screen dimension is always connected 1 to 1 with zoom,
        // it changes how MapEditors's camera viewport size is set depending on orientation.
        this.screen.width = this.zoom * (screenHeight > screenWidth ? screenWidth / screenHeight : 1);
        this.screen.height = this.zoom * (screenHeight < screenWidth ? screenHeight / screenWidth : 1);
        this.screen.cornerX = this.screen.x - this.screen.width / 2;
        this.screen.cornerY = this.screen.y - this.screen.height / 2;

        renderer.setEditorMode(true); // let renderer know that Map data will be updating frequently (not static)
        renderer.setOverlayColor(UserInterface.foregroundColor);
        renderer.setMapData(this.loadedMap);
        renderer.setSelectedPlatforms([]);
        renderer.setSelectedCheckpointParts([]);

        this.editorState = 1;
        UserInterface.gamestate = 7; // start updating MapEditor
    },

    update: function () {
        // called whenever gamestate == 7

        if (this.editorState == 1 || this.editorState == 2) {
            // main map edit screen OR platform select screen

            // SCROLLING THE SCREEN
            // SETTING OBJECTS TO ANGLE SLIDERS VALUES
            // SETTING ZOOM EVERY FRAME
            if (
                TouchHandler.dragging == 1 &&
                !this.dragSelect &&
                !btn_translate.domReference?.classList.contains("pressed") &&
                !btn_resize_BL.domReference?.classList.contains("pressed") &&
                !btn_resize_BR.domReference?.classList.contains("pressed") &&
                !btn_resize_TR.domReference?.classList.contains("pressed") &&
                !btn_resize_TL.domReference?.classList.contains("pressed") &&
                !slider_platformAngle.handle?.classList.contains("pressed") &&
                !slider_playerAngle.handle?.classList.contains("pressed") &&
                !slider_checkpointAngle.handle?.classList.contains("pressed") &&
                !slider_snapping.handle?.classList.contains("pressed")
            ) {
                // ZOOMING
                if (TouchHandler.zoom.isZooming) {
                    this.zoom = this.startingZoom / TouchHandler.zoom.ratio;
                    if (this.zoom > 10000) {
                        this.zoom = 10000;
                    }
                    if (this.zoom < 25) {
                        this.zoom = 25;
                    }
                    // if (Math.abs(this.zoom - 1) < 0.1) {
                    //     // snapping to zoom = 1 if close
                    //     this.zoom = 1;
                    // }

                    // Calculate and track zoom velocity
                    const instantZoomVelocity = this.zoom - this.previousZoom;
                    this.zoomVelocityAverager.pushValue(instantZoomVelocity);
                    this.zoomVelocity = this.zoomVelocityAverager.getAverage();
                    this.previousZoom = this.zoom;
                } else {
                    this.startingZoom = this.zoom;
                    // also set outside of if(dragging) loop so that if both touches
                    // are released on the same frame (and this zooming code isnt run)
                    // startZoom is still set to be the current zoom
                }

                // SCROLLING THE SCREEN
                const scrollInMapUnits = {
                    x: mapToRange(TouchHandler.dragAmountX, 0, screenWidthUI, 0, this.screen.width),
                    y: mapToRange(TouchHandler.dragAmountY, 0, screenHeightUI, 0, this.screen.height),
                };

                // sets scrollVel to average drag amount of past 10 frames
                this.scrollVelAveragerX.pushValue(scrollInMapUnits.x);
                this.scrollVelAveragerY.pushValue(scrollInMapUnits.y);

                this.scrollVelX = this.scrollVelAveragerX.getAverage();
                this.scrollVelY = this.scrollVelAveragerY.getAverage();

                this.screen.x -= scrollInMapUnits.x; // a positive drag (to the right) moves the screen coords neg (to the left)
                this.screen.y -= scrollInMapUnits.y;
            } else {
                // not dragging around screen

                // FIX These shouldnt be set every frame where user isnt dragging. Only on touch release or something
                this.scrollVelAveragerX.clear();
                this.scrollVelAveragerY.clear();
                this.zoomVelocityAverager.clear();
                this.startingZoom = this.zoom; // needs to be set here to avoid double touch zoom reset bug

                // Apply momentum to scroll
                this.screen.x -= this.scrollVelX; // a positive drag (to the right) moves the screen coords neg (to the left)
                this.screen.y -= this.scrollVelY;

                if (Math.abs(this.scrollVelX) > 0.1) {
                    // apply X friction
                    this.scrollVelX -= this.scrollVelX * 3 * dt;
                } else {
                    this.scrollVelX = 0;
                }

                if (Math.abs(this.scrollVelY) > 0.1) {
                    // apply Y friction
                    this.scrollVelY -= this.scrollVelY * 3 * dt;
                } else {
                    this.scrollVelY = 0;
                }

                // Apply momentum to zoom
                if (Math.abs(this.zoomVelocity) > 0.001) {
                    this.zoom += this.zoomVelocity;
                    this.previousZoom = this.zoom; // Keep track for next frame's velocity calculation

                    // Clamp zoom
                    if (this.zoom > 10000) {
                        this.zoom = 10000;
                        this.zoomVelocity = 0;
                    }
                    if (this.zoom < 25) {
                        this.zoom = 25;
                        this.zoomVelocity = 0;
                    }

                    // Update baseline so next pinch gesture is relative to current zoom
                    this.startingZoom = this.zoom;

                    // apply zoom friction differently depending on if user is zooming in (less friction) or out (more friction)
                    // positive zoomVelocity is zooming in
                    this.zoomVelocity -= this.zoomVelocity * (this.zoomVelocity > 0 ? 8 : 20) * dt;
                } else {
                    this.zoomVelocity = 0;
                }

                // UPDATE THE ANGLE OF OBJECTS WHEN THEIR ANGLE SLIDER IS PRESSED
                if (slider_platformAngle.handle?.classList.contains("pressed")) {
                    slider_platformAngle.func();
                }
                if (slider_playerAngle.handle?.classList.contains("pressed")) {
                    slider_playerAngle.func();
                }
                if (slider_checkpointAngle.handle?.classList.contains("pressed")) {
                    slider_checkpointAngle.func();
                }
            }

            // UPDATING THE other 2 SCREEN Perameters every frame incase zoom changes
            // because the larger screen dimension is always connected 1 to 1 with zoom, it changes how mapeditor's
            // camera viewport size is set depending on orientation.
            this.screen.width = this.zoom * (screenHeight > screenWidth ? screenWidth / screenHeight : 1);
            this.screen.height = this.zoom * (screenHeight < screenWidth ? screenHeight / screenWidth : 1);
            this.screen.cornerX = this.screen.x - this.screen.width / 2;
            this.screen.cornerY = this.screen.y - this.screen.height / 2;

            // FIGURING OUT WHICH PLATFORMS TO RENDER IN MAP EDITOR
            this.renderedPlatforms = [];

            this.loadedMap.platforms.forEach((platform) => {
                // Loop through platforms
                platform.hypotenuse = Math.sqrt(platform.width * platform.width + platform.height * platform.height) / 2;

                if (
                    platform.x + platform.hypotenuse > this.screen.cornerX && // coming into frame on left side
                    platform.x - platform.hypotenuse < this.screen.cornerX + this.screen.width && // right side
                    platform.y + platform.hypotenuse + this.loadedMap.style.platformHeight > this.screen.cornerY && // top side
                    platform.y - platform.hypotenuse - (platform.wall ? this.loadedMap.style.wallHeight : 0) <
                        this.screen.cornerY + this.screen.height // bottom side
                ) {
                    this.renderedPlatforms.push(platform); // ADD platform to renderedPlatforms
                }
            });

            // Calculate which renderedPlatforms, checkpoints, and playerStart are in marquee select
            if (this.dragSelect && TouchHandler.dragging) {
                const touch = TouchHandler.touches[0];
                this.dragSelectMarquee.x = Math.min(touch.startX, touch.x);
                this.dragSelectMarquee.y = Math.min(touch.startY, touch.y);
                this.dragSelectMarquee.width = Math.max(touch.startX, touch.x) - this.dragSelectMarquee.x;
                this.dragSelectMarquee.height = Math.max(touch.startY, touch.y) - this.dragSelectMarquee.y;

                // updating the DOM element pos and size
                ui_dragSelectMarquee.domReference.style.left = `${this.dragSelectMarquee.x}px`;
                ui_dragSelectMarquee.domReference.style.top = `${this.dragSelectMarquee.y}px`;
                ui_dragSelectMarquee.domReference.style.width = `${this.dragSelectMarquee.width}px`;
                ui_dragSelectMarquee.domReference.style.height = `${this.dragSelectMarquee.height}px`;

                // marquee rectangle (screen coords) will need to be translated to global map cordinates to compare with platform positions
                const globalMarqueeCornerTL = this.convertToMapCord(this.dragSelectMarquee.x, this.dragSelectMarquee.y);
                const globalMarqueeCornerBR = this.convertToMapCord(
                    this.dragSelectMarquee.x + this.dragSelectMarquee.width,
                    this.dragSelectMarquee.y + this.dragSelectMarquee.height,
                );

                // takes a rectangle defined by center coordinates (x, y), width, height, and angle in radians
                const marqueePolygon = createPolygon(
                    (globalMarqueeCornerTL.x + globalMarqueeCornerBR.x) / 2,
                    (globalMarqueeCornerTL.y + globalMarqueeCornerBR.y) / 2,
                    globalMarqueeCornerBR.x - globalMarqueeCornerTL.x,
                    globalMarqueeCornerBR.y - globalMarqueeCornerTL.y,
                    0,
                );

                this.marqueeSelectedElements = [];

                // Looping PLAFORMS to check if in marquee
                this.renderedPlatforms.forEach((platform) => {
                    const platformPolygon = createPolygon(platform.x, platform.y, platform.width, platform.height, platform.angleRad);

                    if (doPolygonsIntersect(marqueePolygon, platformPolygon)) {
                        // add platform to marqueeSelectedElements. concat is used for selectedElements array -- i dont remember why
                        this.marqueeSelectedElements = this.marqueeSelectedElements.concat(MapEditor.loadedMap.platforms.indexOf(platform));
                    }
                });

                // Looping CHECKPOINTS to check if in marquee
                this.loadedMap.checkpoints.forEach((checkpoint) => {
                    const checkpointIndex = this.loadedMap.checkpoints.indexOf(checkpoint);

                    // CREATE A 3 POINT POLIGON FROM CHECKPOINT
                    const trigger1 = {
                        x: checkpoint.triggerX1,
                        y: checkpoint.triggerY1,
                    };

                    const trigger2 = {
                        x: checkpoint.triggerX2,
                        y: checkpoint.triggerY2,
                    };

                    const respawn = {
                        x: checkpoint.x,
                        y: checkpoint.y,
                    };

                    const checkpointPolygon = [trigger1, trigger2, respawn];

                    if (doPolygonsIntersect(marqueePolygon, checkpointPolygon)) {
                        // add each part of checkpoint to marqueeSelectedElements
                        this.marqueeSelectedElements = this.marqueeSelectedElements.concat([new Array(checkpointIndex, 1)]);
                        this.marqueeSelectedElements = this.marqueeSelectedElements.concat([new Array(checkpointIndex, 2)]);
                        this.marqueeSelectedElements = this.marqueeSelectedElements.concat([new Array(checkpointIndex, 3)]);
                    }
                });

                // Check if playerStart is in marquee
                const playerStart = this.loadedMap.playerStart;
                const playerStartPolygon = createPolygon(playerStart.x, playerStart.y, 32, 32, (playerStart.angle * Math.PI) / 180);

                if (doPolygonsIntersect(marqueePolygon, playerStartPolygon)) {
                    // add playerStart to marqueeSelectedElements
                    this.marqueeSelectedElements = this.marqueeSelectedElements.concat("playerStart");
                }
            }
        } // end of being in editorState 1 or 2

        // changing the editorState
        if (this.editorState == 1 && this.selectedElements.length > 0) {
            this.editorState = 2; // platform edit state w side panel
        }

        if (this.editorState == 2 && this.selectedElements.length == 0) {
            this.editorState = 1;
        }

        // UPDATING DYNAMIC BUTTONS AND SLIDERS EVERY FRAME

        if (this.editorState == 2) {
            // update translate and resize buttons every frame

            if (UserInterface.activeUiGroup.has(btn_translate)) {
                btn_translate.func();
            }

            if (UserInterface.activeUiGroup.has(btn_resize_TL)) {
                btn_resize_BL.func();
                btn_resize_BR.func();
                btn_resize_TR.func();
                btn_resize_TL.func();
            }
        }

        if (this.editorState == 3 && ColorPicker.editingElement != 0) {
            // in map color picker 2nd screen
            ColorPicker.update();
            // ColorPicker.render called in MapEditor.render()
        }

        if (this.editorState == 4) {
            // in map settings screen
            if (slider_platformHeight.handle.classList.contains("pressed")) {
                this.loadedMap.style.platformHeight = UserInterface.getSliderValue(slider_platformHeight);
            }

            if (slider_wallHeight.handle.classList.contains("pressed")) {
                this.loadedMap.style.wallHeight = UserInterface.getSliderValue(slider_wallHeight);
            }

            if (slider_lightDirection.handle.classList.contains("pressed")) {
                this.loadedMap.style.lightDirection = UserInterface.getSliderValue(slider_lightDirection);
            }

            if (slider_lightPitch.handle.classList.contains("pressed")) {
                this.loadedMap.style.lightPitch = UserInterface.getSliderValue(slider_lightPitch);
            }
        }

        // Update the map data within the renderer so that it matches with users updates
        // This should be FIXed. MapEditor should only send specific data about which areas of the map need to be updated
        // MapEditor should already know this info and can save a lot of comparisons that're currently being done by the renderer
        // FIX: renderer.setSelectedPlatforms should only be called when platform selection actually changes
        if (renderer && this.loadedMap !== null) {
            // selectedElements holds platform indices, "playerStart", and checkpoint part arrays.
            // Only platform indices and checkpoints have a selection outline for now. TODO playerStart
            const selectedPlatforms = [];
            const selectedCheckpointParts = [];
            for (const element of this.selectedElements) {
                if (typeof element === "number") selectedPlatforms.push(element);
                else if (Array.isArray(element)) selectedCheckpointParts.push({ checkpointIndex: element[0], part: element[1] });
            }
            for (const element of this.marqueeSelectedElements) {
                if (typeof element === "number") selectedPlatforms.push(element);
                else if (Array.isArray(element)) selectedCheckpointParts.push({ checkpointIndex: element[0], part: element[1] });
            }
            renderer.setSelectedPlatforms(selectedPlatforms);
            renderer.setSelectedCheckpointParts(selectedCheckpointParts);

            renderer.updateMapData(this.loadedMap);
        }
    },

    // UNUSED Kill once checkpoints and other UI is tranfered over
    render: function () {
        if (this.loadedMap !== null) {
            // IF MAP IS LOADED RENDER IT

            if (!this.editorState == 3 && !this.editorState == 4) {
                // not in map color or settings screen so RENDER MAP

                const ctx = null; // this will break

                ctx.save(); // zooming everything to render MAP first
                ctx.scale(this.zoom, this.zoom);

                ctx.translate(-this.screen.cornerX, -this.screen.cornerY); // translate to map orgin

                ctx.fillRect(-2, -2, 4, 4); // (0,0) draw map origin

                // DRAW PLATFORM SIDES BELOW TOPS
                this.renderedPlatforms.forEach((platform) => {
                    // SIDES OF PLATFORMS
                    ctx.save(); // #18a
                    ctx.translate(platform.x, platform.y);

                    if (platform.wall) {
                        ctx.fillStyle = getShadedColor(this.loadedMap.style.wallSideColor, 0.3, this.loadedMap.style);
                    } else if (platform.endzone) {
                        ctx.fillStyle = getShadedColor(this.loadedMap.style.endZoneSideColor, 0.3, this.loadedMap.style);
                    } else {
                        ctx.fillStyle = getShadedColor(this.loadedMap.style.platformSideColor, 0.3, this.loadedMap.style);
                    }

                    // corners array order: BL BR TR TL

                    // ALWAYS RENDER BOTTOM SIDE. side2
                    ctx.fillStyle = platform.shaded_sideColor2;
                    ctx.beginPath();
                    ctx.moveTo(platform.corners[1][0], platform.corners[1][1]); // BR
                    ctx.lineTo(platform.corners[0][0], platform.corners[0][1]); // BL
                    ctx.lineTo(platform.corners[0][0], platform.corners[0][1] + this.loadedMap.style.platformHeight); // BL + height
                    ctx.lineTo(platform.corners[1][0], platform.corners[1][1] + this.loadedMap.style.platformHeight); // BR + height
                    ctx.closePath();
                    ctx.fill();

                    if (platform.angle > 0) {
                        // side3 right side

                        ctx.fillStyle = platform.shaded_sideColor3; // sideColor3
                        ctx.beginPath();
                        ctx.moveTo(platform.corners[1][0], platform.corners[1][1]); // BR
                        ctx.lineTo(platform.corners[2][0], platform.corners[2][1]); // TR
                        ctx.lineTo(platform.corners[2][0], platform.corners[2][1] + this.loadedMap.style.platformHeight); // TR + height
                        ctx.lineTo(platform.corners[1][0], platform.corners[1][1] + this.loadedMap.style.platformHeight); // BR + height
                        ctx.closePath();
                        ctx.fill();
                    }

                    if (platform.angle < 0) {
                        // side1 left side

                        ctx.fillStyle = platform.shaded_sideColor1; // sideColor1
                        ctx.beginPath();
                        ctx.moveTo(platform.corners[0][0], platform.corners[0][1]); // BL
                        ctx.lineTo(platform.corners[3][0], platform.corners[3][1]); // TL
                        ctx.lineTo(platform.corners[3][0], platform.corners[3][1] + this.loadedMap.style.platformHeight); // TL + height
                        ctx.lineTo(platform.corners[0][0], platform.corners[0][1] + this.loadedMap.style.platformHeight); // BL + height
                        ctx.closePath();
                        ctx.fill();
                    }

                    ctx.restore(); // #18 back to map origin translation
                });

                // RENDER PLATFORMS TOPS
                this.renderedPlatforms.forEach((platform) => {
                    // DRAW PLATFORM TOP
                    ctx.save(); // ROTATING for Platforms
                    ctx.translate(platform.x, platform.y);
                    ctx.rotate((platform.angle * Math.PI) / 180);

                    // Change to endzone color if needed
                    if (platform.wall) {
                        ctx.fillStyle = this.loadedMap.style.wallTopColor;
                    } else if (platform.endzone) {
                        ctx.fillStyle = this.loadedMap.style.endZoneTopColor;
                    } else {
                        ctx.fillStyle = this.loadedMap.style.platformTopColor;
                    }

                    ctx.fillRect(-platform.width / 2, -platform.height / 2, platform.width, platform.height);

                    // DRAWING THE BORDER AROUND THE SELECTED PLATFORM
                    if (
                        this.selectedElements.includes(MapEditor.loadedMap.platforms.indexOf(platform)) ||
                        this.marqueeSelectedElements.includes(MapEditor.loadedMap.platforms.indexOf(platform))
                    ) {
                        ctx.strokeStyle = UserInterface.darkMode ? UserInterface.darkColor_1 : UserInterface.lightColor_1;
                        ctx.lineWidth = 4;
                        ctx.strokeRect(-platform.width / 2 + 2, -platform.height / 2 + 2, platform.width - 4, platform.height - 4);
                    }

                    ctx.restore(); // restoring platform rotation and translation

                    // PLAFORM RENDERING DEBUG TEXT
                    // if (UserInterface.settings.debugText == 1) {
                    //     ctx.fillStyle = "#FFFFFF";
                    //     ctx.fillText("position: " + platform.x + ", " + platform.y, platform.x + 5, platform.y - 5);

                    //     //origin
                    //     ctx.fillStyle = "#00FF00";
                    //     ctx.fillRect(platform.x - 3, platform.y - 3, 6, 6)
                    // }
                });

                // RENDER WALLS ADDITIONAL HEIGHT
                this.renderedPlatforms.forEach((platform) => {
                    if (platform.wall) {
                        // DRAW WALL RAISED TOP
                        ctx.save(); // ROTATING for Platform
                        ctx.translate(platform.x, platform.y - MapEditor.loadedMap.style.wallHeight);
                        ctx.rotate((platform.angle * Math.PI) / 180);

                        ctx.strokeStyle = getShadedColor(this.loadedMap.style.wallTopColor, 0.25, this.loadedMap.style);
                        ctx.lineWidth = 4;

                        ctx.strokeRect(-platform.width / 2 + 2, -platform.height / 2 + 2, platform.width - 4, platform.height - 4);

                        ctx.restore(); // restoring platform rotation and translation
                    }
                });

                // RENDER CHECKPOINTS
                this.loadedMap.checkpoints.forEach((checkpoint) => {
                    const checkpointIndex = this.loadedMap.checkpoints.indexOf(checkpoint);

                    ctx.strokeStyle = ctx.fillStyle = UserInterface.darkMode ? UserInterface.darkColor_1 : UserInterface.lightColor_1;
                    ctx.lineWidth = 5;
                    ctx.beginPath();
                    ctx.moveTo(checkpoint.triggerX1, checkpoint.triggerY1);
                    ctx.lineTo(checkpoint.triggerX2, checkpoint.triggerY2);
                    ctx.stroke();

                    // trigger 1
                    ctx.beginPath();
                    ctx.arc(checkpoint.triggerX1, checkpoint.triggerY1, 20, 0, 2 * Math.PI);
                    ctx.fill();

                    // if trigger 1 selected highlight
                    if (
                        this.selectedElements.some((element) => Array.isArray(element) && this.arraysAreEqual(element, [checkpointIndex, 1])) ||
                        this.marqueeSelectedElements.some((element) => Array.isArray(element) && this.arraysAreEqual(element, [checkpointIndex, 1]))
                    ) {
                        ctx.strokeStyle = UserInterface.darkColor_1;
                        ctx.lineWidth = 6;
                        ctx.beginPath();
                        ctx.arc(checkpoint.triggerX1, checkpoint.triggerY1, 20, 0, 2 * Math.PI);
                        ctx.stroke();

                        ctx.strokeStyle = UserInterface.lightColor_1;
                        ctx.lineWidth = 2;
                        ctx.beginPath();
                        ctx.arc(checkpoint.triggerX1, checkpoint.triggerY1, 20, 0, 2 * Math.PI);
                        ctx.stroke();
                    }

                    // trigger 2
                    ctx.beginPath();
                    ctx.arc(checkpoint.triggerX2, checkpoint.triggerY2, 20, 0, 2 * Math.PI);
                    ctx.fill();

                    // if trigger 2 selected highlight
                    if (
                        this.selectedElements.some((element) => Array.isArray(element) && this.arraysAreEqual(element, [checkpointIndex, 2])) ||
                        this.marqueeSelectedElements.some((element) => Array.isArray(element) && this.arraysAreEqual(element, [checkpointIndex, 2]))
                    ) {
                        ctx.strokeStyle = UserInterface.darkColor_1;
                        ctx.lineWidth = 6;
                        ctx.beginPath();
                        ctx.arc(checkpoint.triggerX2, checkpoint.triggerY2, 20, 0, 2 * Math.PI);
                        ctx.stroke();

                        ctx.strokeStyle = UserInterface.lightColor_1;
                        ctx.lineWidth = 2;
                        ctx.beginPath();
                        ctx.arc(checkpoint.triggerX2, checkpoint.triggerY2, 20, 0, 2 * Math.PI);
                        ctx.stroke();
                    }

                    // playerRestart pos
                    ctx.save();
                    ctx.translate(checkpoint.x, checkpoint.y);
                    ctx.rotate((checkpoint.angle * Math.PI) / 180);
                    ctx.lineWidth = 3;
                    ctx.strokeRect(-16, -16, 32, 32);

                    // draw player arrow
                    ctx.lineWidth = 2;
                    ctx.beginPath();
                    ctx.moveTo(8, 0);
                    ctx.lineTo(-5, -7);
                    ctx.lineTo(-5, 7);
                    ctx.lineTo(8, 0);
                    ctx.stroke();
                    ctx.restore();

                    // if playerRestart selected highlight
                    if (
                        this.selectedElements.some((element) => Array.isArray(element) && this.arraysAreEqual(element, [checkpointIndex, 3])) ||
                        this.marqueeSelectedElements.some((element) => Array.isArray(element) && this.arraysAreEqual(element, [checkpointIndex, 3]))
                    ) {
                        ctx.save();
                        ctx.translate(checkpoint.x, checkpoint.y);
                        ctx.rotate((checkpoint.angle * Math.PI) / 180);

                        ctx.strokeStyle = UserInterface.darkColor_1;
                        ctx.lineWidth = 6;
                        ctx.strokeRect(-16, -16, 32, 32);

                        ctx.strokeStyle = UserInterface.lightColor_1;
                        ctx.lineWidth = 2;
                        ctx.strokeRect(-16, -16, 32, 32);
                        ctx.restore();
                    }

                    // draw lines conecting to the playerRestart
                    ctx.beginPath();
                    ctx.setLineDash([6, 12]);
                    // ctx.strokeStyle = "#FFFFFF88"
                    ctx.moveTo(checkpoint.triggerX1, checkpoint.triggerY1);
                    ctx.lineTo(checkpoint.x, checkpoint.y);
                    ctx.lineTo(checkpoint.triggerX2, checkpoint.triggerY2);
                    ctx.stroke();
                    ctx.setLineDash([]);
                }); // end of loadedMap.checkpoints.forEach

                // RENDER THE PLAYER START
                ctx.save(); // player rotation translate save
                ctx.translate(this.loadedMap.playerStart.x, this.loadedMap.playerStart.y);
                ctx.rotate((this.loadedMap.playerStart.angle * Math.PI) / 180);
                ctx.fillStyle = this.loadedMap.style.playerColor;
                ctx.fillRect(-16, -16, 32, 32);

                // draw player arrow
                ctx.strokeStyle = "#000000";
                ctx.lineWidth = 1;
                ctx.beginPath();
                ctx.moveTo(8, 0);
                ctx.lineTo(-5, -7);
                ctx.lineTo(-5, 7);
                ctx.lineTo(8, 0);
                ctx.stroke();

                // DRAWING SELECTION BORDER AROUND PLAYER
                if (this.selectedElements.includes("playerStart") || this.marqueeSelectedElements.includes("playerStart")) {
                    ctx.strokeStyle = UserInterface.darkColor_1;
                    ctx.lineWidth = 6;
                    ctx.strokeRect(-13, -13, 26, 26);

                    ctx.strokeStyle = UserInterface.lightColor_1;
                    ctx.lineWidth = 2;
                    ctx.strokeRect(-13, -13, 26, 26);
                }

                ctx.restore(); // player rotation and translate restoring

                ctx.restore(); // restoring screen.x and screen.y translation and zoom
                // essentially translating(+screen.x, +screen.y)
                // END OF ZOOM SCALED MAP RENDERING
            }
        }
    },

    touchReleased: function (x, y) {
        // only ever called if editorState == 1 or 2
        // x and y are already canvas scaled

        if (Math.abs(this.scrollVelX) > 0.5 || Math.abs(this.scrollVelY) > 0.5) {
            // if scrolling/panning
            return;
        }

        // if released within the edit platform side panel and panel is visible
        if (
            this.editorState == 2 && // something is selected
            !this.dragSelect && // dragSelect hides side panel
            UserInterface.isPointInsideElement(x, y, UserInterface.uiContainer.querySelector(".ui_editorSidePanel"))
        ) {
            return;
        }

        // Maps the screens touch to the map's zoomed and panned view
        const touchMapped = this.convertToMapCord(x, y);

        if (this.dragSelect) {
            // release from dragSelect
            this.dragSelect = false;
            UserInterface.setToggleState(toggle_dragSelect, false); // reset toggle button

            // add marqueeSelectedElements to selectedElements
            // need to make sure each platform, checkpoint, and playerStart isnt already selected before adding
            this.marqueeSelectedElements.forEach((elementIndex) => {
                if (Array.isArray(elementIndex)) {
                    // if element is checkpoint
                    if (!this.selectedElements.some((element) => this.arraysAreEqual(element, elementIndex))) {
                        // checkpoint is NOT already selected
                        this.selectedElements = this.selectedElements.concat([elementIndex]);
                    }
                } else {
                    // elementIndex is platform or playerStart

                    if (!this.selectedElements.includes(elementIndex)) {
                        this.selectedElements = this.selectedElements.concat(elementIndex);
                    }
                }
            });

            this.marqueeSelectedElements = [];

            this.setButtonGroup();

            this.updateSidePanel();

            return;
        }

        // used to check if clicked on platforms
        function isPointInRect(pointX, pointY, rect) {
            // Convert angle from degrees to radians
            const angleRad = (rect.angle * Math.PI) / 180;

            // Calculate the sine and cosine of the angle
            const cosAngle = Math.cos(angleRad);
            const sinAngle = Math.sin(angleRad);

            // Translate point to rectangle's coordinate system (centered at origin)
            const translatedX = pointX - rect.x;
            const translatedY = pointY - rect.y;

            // Rotate point to align with the rectangle (reverse rotation)
            const rotatedX = cosAngle * translatedX + sinAngle * translatedY;
            const rotatedY = -sinAngle * translatedX + cosAngle * translatedY;

            // Check if the rotated point is within the axis-aligned rectangle
            const halfWidth = rect.width / 2;
            const halfHeight = rect.height / 2;

            const isInside = Math.abs(rotatedX) <= halfWidth && Math.abs(rotatedY) <= halfHeight;

            return isInside;
        }

        const playerStartRect = {
            x: this.loadedMap.playerStart.x,
            y: this.loadedMap.playerStart.y,
            width: 32,
            height: 32,
            angle: this.loadedMap.playerStart.angle,
        };

        // RELEASED ON playerStart
        if (isPointInRect(touchMapped.x, touchMapped.y, playerStartRect)) {
            if (this.selectedElements.includes("playerStart")) {
                // toggle playerStart off
                const indexOfPlayerStart = this.selectedElements.indexOf("playerStart");
                this.selectedElements.splice(indexOfPlayerStart, 1);
            } else {
                // toggle playerStart on
                this.selectedElements = this.multiSelect ? this.selectedElements.concat("playerStart") : ["playerStart"];
            }

            this.setButtonGroup();
            this.updateSidePanel();

            return;
        }

        // RELEASED ON checkpoint
        let clickedCheckpoint = false;
        this.loadedMap.checkpoints.forEach((checkpoint) => {
            const checkpointIndex = this.loadedMap.checkpoints.indexOf(checkpoint);

            if (
                // released checkpoint trigger 1
                Math.abs(checkpoint.triggerX1 - touchMapped.x) <= 20 &&
                Math.abs(checkpoint.triggerY1 - touchMapped.y) <= 20
            ) {
                if (this.selectedElements.some((element) => this.arraysAreEqual(element, [checkpointIndex, 1]))) {
                    // toggle trigger1 off
                    const indexOfSelectionItem = this.selectedElements.findIndex((element) => this.arraysAreEqual(element, [checkpointIndex, 1]));
                    this.selectedElements.splice(indexOfSelectionItem, 1);
                } else {
                    // toggle trigger1 on
                    this.selectedElements = this.multiSelect
                        ? this.selectedElements.concat([new Array(this.loadedMap.checkpoints.indexOf(checkpoint), 1)])
                        : [new Array(this.loadedMap.checkpoints.indexOf(checkpoint), 1)];
                }

                this.setButtonGroup();
                this.updateSidePanel();

                clickedCheckpoint = true;
                return;
            }

            if (
                // released on checkpoint trigger 2
                Math.abs(checkpoint.triggerX2 - touchMapped.x) <= 20 &&
                Math.abs(checkpoint.triggerY2 - touchMapped.y) <= 20
            ) {
                if (this.selectedElements.some((element) => this.arraysAreEqual(element, [checkpointIndex, 2]))) {
                    // toggle trigger2 off
                    const indexOfSelectionItem = this.selectedElements.findIndex((element) => this.arraysAreEqual(element, [checkpointIndex, 2]));
                    this.selectedElements.splice(indexOfSelectionItem, 1);
                } else {
                    // toggle trigger2 on
                    this.selectedElements = this.multiSelect
                        ? this.selectedElements.concat([new Array(this.loadedMap.checkpoints.indexOf(checkpoint), 2)])
                        : [new Array(this.loadedMap.checkpoints.indexOf(checkpoint), 2)];
                }

                this.setButtonGroup();
                this.updateSidePanel();

                clickedCheckpoint = true;
                return;
            }

            if (
                // released on playerRestart
                Math.abs(checkpoint.x - touchMapped.x) <= 20 &&
                Math.abs(checkpoint.y - touchMapped.y) <= 20
            ) {
                if (this.selectedElements.some((element) => this.arraysAreEqual(element, [checkpointIndex, 3]))) {
                    // toggle platerRestart off
                    const indexOfSelectionItem = this.selectedElements.findIndex((element) => this.arraysAreEqual(element, [checkpointIndex, 3]));
                    this.selectedElements.splice(indexOfSelectionItem, 1);
                } else {
                    // toggle playerRestart on
                    this.selectedElements = this.multiSelect
                        ? this.selectedElements.concat([new Array(this.loadedMap.checkpoints.indexOf(checkpoint), 3)])
                        : [new Array(this.loadedMap.checkpoints.indexOf(checkpoint), 3)];
                }

                this.setButtonGroup();
                this.updateSidePanel();

                clickedCheckpoint = true;
                return;
            }
        }); // end of looping through each checkpoint
        if (clickedCheckpoint) {
            return;
        } // avoids clicking platform below

        // RELEASED ON platform
        this.renderedPlatforms.forEach((platform) => {
            if (isPointInRect(touchMapped.x, touchMapped.y, platform)) {
                if (this.selectedElements.includes(this.loadedMap.platforms.indexOf(platform))) {
                    // if platform is already selected -- deselect it
                    // toggle platform off
                    const indexOfPlatform = this.selectedElements.indexOf(this.loadedMap.platforms.indexOf(platform));
                    this.selectedElements.splice(indexOfPlatform, 1);
                } else {
                    // toggle platform on
                    if (this.multiSelect) {
                        this.selectedElements = this.selectedElements.concat(this.loadedMap.platforms.indexOf(platform));
                    } else {
                        this.selectedElements = [this.loadedMap.platforms.indexOf(platform)];
                    }
                }

                this.setButtonGroup();
                if (
                    UserInterface.activeUiGroup.has(ui_editorSidePanel_platform) ||
                    UserInterface.activeUiGroup.has(ui_editorSidePanel_multi) ||
                    UserInterface.activeUiGroup.has(ui_editorSidePanel_player) ||
                    UserInterface.activeUiGroup.has(ui_editorSidePanel_checkpoint)
                ) {
                    this.updateSidePanel();
                }

                return;
            }
        }); // end of looping through all renderedPlatforms
    },

    updatePlatformCorners: function (platform) {
        // needs to be called when platform is edited
        platform.hypotenuse = Math.sqrt(platform.width * platform.width + platform.height * platform.height) / 2;
        platform.angleRad = platform.angle * (Math.PI / 180);
        platform.corners = [
            // order: BL BR TR TL (relative coords to platform origin)
            // bot left corner
            [
                -((platform.width / 2) * Math.cos(platform.angleRad)) - (platform.height / 2) * Math.sin(platform.angleRad),
                -((platform.width / 2) * Math.sin(platform.angleRad)) + (platform.height / 2) * Math.cos(platform.angleRad),
            ],

            // bot right corner
            [
                (platform.width / 2) * Math.cos(platform.angleRad) - (platform.height / 2) * Math.sin(platform.angleRad),
                (platform.width / 2) * Math.sin(platform.angleRad) + (platform.height / 2) * Math.cos(platform.angleRad),
            ],

            // top right corner
            [
                (platform.width / 2) * Math.cos(platform.angleRad) + (platform.height / 2) * Math.sin(platform.angleRad),
                (platform.width / 2) * Math.sin(platform.angleRad) - (platform.height / 2) * Math.cos(platform.angleRad),
            ],

            // top left corner
            [
                -((platform.width / 2) * Math.cos(platform.angleRad)) + (platform.height / 2) * Math.sin(platform.angleRad),
                -((platform.width / 2) * Math.sin(platform.angleRad)) - (platform.height / 2) * Math.cos(platform.angleRad),
            ],
        ];
    },

    saveCustomMap: async function (mapName) {
        const map = this.loadedMap;

        downloadMap = {};
        downloadMap.playerStart = {
            x: map.playerStart.x,
            y: map.playerStart.y,
            angle: map.playerStart.angle,
        };
        downloadMap.checkpoints = map.checkpoints;
        downloadMap.style = {
            platformTopColor: map.style.platformTopColor,
            platformSideColor: map.style.platformSideColor,
            wallTopColor: map.style.wallTopColor,
            wallSideColor: map.style.wallSideColor,
            endZoneTopColor: map.style.endZoneTopColor,
            endZoneSideColor: map.style.endZoneSideColor,
            backgroundColor: map.style.backgroundColor,
            playerColor: map.style.playerColor,
            directLight: map.style.directLight ?? "rba(255,255,255)",
            ambientLight: map.style.ambientLight ?? "rba(140,184,198)",
            platformHeight: map.style.platformHeight,
            wallHeight: map.style.wallHeight,
            lightDirection: map.style.lightDirection,
            lightPitch: map.style.lightPitch,
        };
        downloadMap.platforms = [];
        map.platforms.forEach((platform) => {
            downloadMap.platforms.push({
                x: platform.x,
                y: platform.y,
                width: platform.width,
                height: platform.height,
                angle: platform.angle,
                angleRad: platform.angleRad,
                endzone: platform.endzone,
                wall: platform.wall,
                hypotenuse: platform.hypotenuse,
                corners: platform.corners, // relative to platform origin. ordered BL BR TR TL. Blubber Turtle
            });
        });

        downloadMap.platforms = sortPlatforms(downloadMap.platforms);

        await writeCustomMap(downloadMap, mapName);

        function sortPlatforms(platforms) {
            // returns array of sorted platforms
            const millis = Date.now();

            // create all generated properties for each platform
            platforms.forEach((platform) => {
                function sortCornersX(a, b) {
                    // if return is negative ... a comes first
                    // if return is positive ... b comes first
                    // return is 0... nothing is changed
                    if (a[0] < b[0]) {
                        return -1;
                    }
                    if (a[0] > b[0]) {
                        return 1;
                    }
                    return 0;
                }

                // toSorted() isnt supported by old safari
                platform.cornersSorted = [...platform.corners];
                platform.cornersSorted.sort(sortCornersX);

                // Global coordinates of left and rightmost corners
                platform.leftMostCornerX = platform.cornersSorted[0][0] + platform.x;
                platform.leftMostCornerY = platform.cornersSorted[0][1] + platform.y;

                platform.rightMostCornerX = platform.cornersSorted[3][0] + platform.x;
                platform.rightMostCornerY = platform.cornersSorted[3][1] + platform.y;

                // Get global coordinates of top and bot corners
                if (platform.cornersSorted[1][1] < platform.cornersSorted[2][1]) {
                    platform.topCornerX = platform.cornersSorted[1][0] + platform.x;
                    platform.topCornerY = platform.cornersSorted[1][1] + platform.y;
                    platform.botCornerX = platform.cornersSorted[2][0] + platform.x;
                    platform.botCornerY = platform.cornersSorted[2][1] + platform.y;
                } else {
                    platform.topCornerX = platform.cornersSorted[2][0] + platform.x;
                    platform.topCornerY = platform.cornersSorted[2][1] + platform.y;
                    platform.botCornerX = platform.cornersSorted[1][0] + platform.x;
                    platform.botCornerY = platform.cornersSorted[1][1] + platform.y;
                }

                platform.getSplitLineY = function (x) {
                    // y = mx + b
                    // m = rise over run
                    const slope = (this.rightMostCornerY - this.leftMostCornerY) / (this.rightMostCornerX - this.leftMostCornerX);
                    // b = y - mx
                    const b = this.rightMostCornerY - slope * this.rightMostCornerX;
                    const y = slope * x + b;

                    if (x > this.rightMostCornerX) {
                        return this.rightMostCornerY;
                    } // keeps y value within the platform's bounds...
                    if (x < this.leftMostCornerX) {
                        return this.leftMostCornerY;
                    } // ...doesnt extend the function past the corners
                    return y;
                };
            });

            console.log("platforms.length = " + platforms.length);

            function test_A_below_B(a, b) {
                if (
                    (a.x <= b.x && a.rightMostCornerY > b.getSplitLineY(a.rightMostCornerX)) || // a is to the left && a's rightCorner is below/infront of b split line
                    (a.x > b.x && a.leftMostCornerY > b.getSplitLineY(a.leftMostCornerX)) // a is to the right && a's leftCorner is below/infront of b split line
                ) {
                    return true; // a is below/infront of b
                } else {
                    return false; // a is NOT below/infront of b
                }
            }

            // CREATE ADJACENCY (occludes) LIST WITHIN PLATFORM OBJECTS

            platforms.forEach((platform1, i) => {
                platform1.occludes = [];
                const platform1_adjustedHeight = platform1.wall ? downloadMap.style.wallHeight : 0;

                platforms.forEach((platform2, i) => {
                    const platform2_adjustedHeight = platform2.wall ? downloadMap.style.wallHeight : 0;

                    // CLOSE ENOUGH TO TEST FOR OCCLUSION
                    if (
                        // also should exclude checking if platform2 is already occluding platform1 -- they cant occlude each other
                        platform1 !== platform2 &&
                        platform1.rightMostCornerX >= platform2.leftMostCornerX &&
                        platform1.leftMostCornerX <= platform2.rightMostCornerX && // infront of each other horizontally
                        platform1.topCornerY - platform1_adjustedHeight <= platform2.botCornerY + downloadMap.style.platformHeight &&
                        platform1.botCornerY + downloadMap.style.platformHeight >= platform2.topCornerY - platform2_adjustedHeight
                    ) {
                        if (test_A_below_B(platform1, platform2)) {
                            platform1.occludes.push(platforms.indexOf(platform2));
                        }
                    }
                });
            });

            function topologicalSort(platforms) {
                const visited = new Set(); // list of all the already visited platforms. Set is quick to search through and prevents duplicates
                const sorted = [];

                function dfs(platform) {
                    // Depth-First Search
                    visited.add(platform);

                    platform.occludes.forEach((occluded_platform_index) => {
                        // loop through each platform that is occluded by this "key" platform
                        if (!visited.has(platforms[occluded_platform_index])) {
                            // if havent visited this constraint_platform
                            dfs(platforms[occluded_platform_index]); // recursive call of dfs to go deeper into the tree
                        }
                    });

                    sorted.push(platform); // if cant go deeper then add this platform to the sorted array
                }

                platforms.forEach((platform, i) => {
                    // loop through each platform in platforms array
                    if (!visited.has(platform)) {
                        dfs(platform);
                    }
                });

                return sorted;
            }

            const sortedPlatforms = topologicalSort(platforms);

            console.log("finished sort in: " + (Date.now() - millis) + "ms");

            // sort the actual platforms based on these sorted indexes
            return sortedPlatforms;
        }

        async function writeCustomMap(exportObj, exportName) {
            const mapBlob = new Blob([JSON.stringify(exportObj, null, 2)], { type: "application/json" });
            await writeFile(exportName + ".json", mapBlob, "maps");
            console.log("Successfully saved map: " + exportName);
        }
    },

    leaveMapEditor: function () {
        // reset everything and go back to MapBrowser

        MapEditor.loadedMap = null;
        MapEditor.zoom = 900;
        MapEditor.screen.x = 0;
        MapEditor.screen.y = 0;
        MapEditor.screen.width = 900; // this gets updated on init anyway
        MapEditor.screen.height = 900; // no real reason to "reset" it here
        MapEditor.scrollVelX = 0;
        MapEditor.scrollVelY = 0;
        MapEditor.mapNameBeingEdited = null;

        MapEditor.renderedPlatforms = [];
        MapEditor.selectedElements = [];

        MapEditor.dragSelect = false;
        MapEditor.multiSelect = false;

        MapEditor.snapAmount = 2;

        UserInterface.updateUiColorMode("light");

        btn_mapEditor.func(); // press the main menu's Map Editor button to set up Map Editor Browser
    },

    convertToMapCord: function (screenX, screenY) {
        const mapX = mapToRange(screenX, 0, screenWidthUI, this.screen.cornerX, this.screen.cornerX + this.screen.width);
        const mapY = mapToRange(screenY, 0, screenHeightUI, this.screen.cornerY, this.screen.cornerY + this.screen.height);

        return {
            x: mapX,
            y: mapY,
        };
    },

    setButtonGroup: function () {
        // setting UiGroups and syncing nesesary sliders and buttons

        if (MapEditor.selectedElements.length == 0) {
            // nothing selected
            UserInterface.switchToUiGroup(UserInterface.uiGroup_mapEditorInterface);
        } else if (MapEditor.selectedElements.length > 1) {
            // multiple elements selected
            UserInterface.switchToUiGroup(UserInterface.uiGroup_editMultiSelect);
        } else {
            // one element is selected
            if (MapEditor.selectedElements.includes("playerStart")) {
                UserInterface.switchToUiGroup(UserInterface.uiGroup_editPlayerStart);
                slider_playerAngle.func({ sync: true });
            } else if (Array.isArray(MapEditor.selectedElements[0])) {
                // checkpoint part is selected
                UserInterface.switchToUiGroup(UserInterface.uiGroup_editCheckpoint);
                slider_checkpointAngle.func({ sync: true });
            } else {
                // platform is selected
                UserInterface.switchToUiGroup(UserInterface.uiGroup_editPlatform);
                slider_platformAngle.func({ sync: true });

                toggle_wall.func({ sync: true });

                toggle_endzone.func({ sync: true });
            }
        }
    },

    updateSidePanel: function () {
        // called when:
        // translate and resize buttons are dragged
        // platform or checkpoint or playerStart get selected or drag select ends (MapEditor.touchReleased)
        // items are duplicated, or added platform or added checkpoint
        // item is unselected

        if (MapEditor.multiSelect && MapEditor.selectedElements.length > 1) {
            // Multiple elements selected

            ui_elementTitle.domReference.textContent = `Group Selection`;

            const countData = MapEditor.indexSelectedElements();
            let lines = [];
            if (countData.platforms > 0) {
                lines.push(`Platforms: ${countData.platforms}`);
            }
            if (countData.walls > 0) {
                lines.push(`Walls: ${countData.walls}`);
            }
            if (countData.endZones > 0) {
                lines.push(`End Zones: ${countData.endZones}`);
            }
            if (countData.checkpoints > 0) {
                lines.push(`Checkpoints: ${countData.checkpoints}`);
            }
            if (countData.playerStart > 0) {
                lines.push(`Player Start: ${countData.playerStart}`);
            }
            ui_elementInfo.domReference.innerHTML = lines.join("<br>");

            return;
        }

        if (MapEditor.selectedElements[0] == "playerStart") {
            // playerStart is selected
            ui_elementTitle.domReference.textContent = `Player Start`;
            ui_elementInfo.domReference.textContent = `Position: ${MapEditor.loadedMap.playerStart.x}, ${MapEditor.loadedMap.playerStart.y}`;

            return;
        }

        if (Array.isArray(MapEditor.selectedElements[0])) {
            // checkpoint is selected
            ui_elementTitle.domReference.textContent = `Checkpoint`;

            ui_elementInfo.domReference.innerHTML = `
                Trigger 1: 
                ${MapEditor.loadedMap.checkpoints[MapEditor.selectedElements[0][0]].triggerX1}, 
                ${MapEditor.loadedMap.checkpoints[MapEditor.selectedElements[0][0]].triggerY1}
                <br>
                Trigger 2: ${MapEditor.loadedMap.checkpoints[MapEditor.selectedElements[0][0]].triggerX2}, 
                ${MapEditor.loadedMap.checkpoints[MapEditor.selectedElements[0][0]].triggerY2}
                <br>
                Respawn: ${MapEditor.loadedMap.checkpoints[MapEditor.selectedElements[0][0]].x}, 
                ${MapEditor.loadedMap.checkpoints[MapEditor.selectedElements[0][0]].y}
            `.trim();

            return;
        }

        if (MapEditor.selectedElements.length > 0) {
            // platform is selected
            ui_elementTitle.domReference.textContent = `Platform`;

            const approxSignX = MapEditor.loadedMap.platforms[MapEditor.selectedElements[0]].x % 1 == 0 ? "" : "~";
            const approxSignY = MapEditor.loadedMap.platforms[MapEditor.selectedElements[0]].y % 1 == 0 ? "" : "~";

            ui_elementInfo.domReference.innerHTML = `
            Position: 
            ${approxSignX}${Math.round(MapEditor.loadedMap.platforms[MapEditor.selectedElements[0]].x)}, 
            ${approxSignY}${Math.round(MapEditor.loadedMap.platforms[MapEditor.selectedElements[0]].y)}
            <br>
            Size: 
            ${MapEditor.loadedMap.platforms[MapEditor.selectedElements[0]].width}, 
            ${MapEditor.loadedMap.platforms[MapEditor.selectedElements[0]].height}
        `.trim();
        }

        // else: last item was unselected - no need to update side panel, it's gone
    },

    arraysAreEqual: function (a, b) {
        // used to test if two arrays == each other
        if (a === b) return true;
        if (a == null || b == null) return false;
        if (a.length !== b.length) return false;

        for (var i = 0; i < a.length; ++i) {
            if (a[i] !== b[i]) return false;
        }
        return true;
    },

    indexSelectedElements: function () {
        // counts how many of each object are within MapEditor.selectedElements
        const info = {
            platforms: 0,
            walls: 0,
            endZones: 0,
            checkpoints: 0,
            playerStart: 0,
        };

        const checkpointIds = new Set();

        for (const item of this.selectedElements) {
            if (typeof item === "number") {
                const platform = MapEditor.loadedMap.platforms[item];
                if (platform.wall) {
                    info.walls++;
                } else if (platform.endzone) {
                    info.endZones++;
                } else {
                    info.platforms++;
                }
            } else if (Array.isArray(item)) {
                checkpointIds.add(item[0]);
            } else if (item === "playerStart") {
                info.playerStart++;
            }
        }

        info.checkpoints = checkpointIds.size;
        return info;
    },

    resizeBtnFuncLogic: function (btn, cornerIndex, pinnedIndex, offsetX, offsetY, widthSign, heightSign) {
        // Could remove the offsetX and offsetY and just calculate it on the fly:
        // Would need to get the button dom rect though so it's technically less performant
        // widthSign * buttonRect.width/2
        // heightSign * buttonRect.height/2

        const platform = MapEditor.loadedMap.platforms[MapEditor.selectedElements[0]];

        if (!btn.classList.contains("pressed")) {
            // position button at corner of element
            const corner = platform.corners[cornerIndex];
            const cornerMappedX = mapToRange(
                platform.x + corner[0],
                MapEditor.screen.cornerX,
                MapEditor.screen.cornerX + MapEditor.screen.width,
                0,
                screenWidthUI,
            );
            const cornerMappedY = mapToRange(
                platform.y + corner[1],
                MapEditor.screen.cornerY,
                MapEditor.screen.cornerY + MapEditor.screen.height,
                0,
                screenHeightUI,
            );
            UserInterface.setGizmoBtnPos(btn, cornerMappedX + offsetX, cornerMappedY + offsetY);
            return;
        }

        // move button according to drag
        let btnPos = UserInterface.getGizmoBtnPos(btn);
        btnPos.x += TouchHandler.dragAmountX;
        btnPos.y += TouchHandler.dragAmountY;
        UserInterface.setGizmoBtnPos(btn, btnPos.x, btnPos.y);

        // panning when drag near edges of screen
        const panSpeed = (MapEditor.zoom / 3) * dt;
        if (btnPos.x > screenWidthUI - 64) {
            MapEditor.screen.x += panSpeed;
        }
        if (btnPos.x < 64) {
            MapEditor.screen.x -= panSpeed;
        }
        if (btnPos.y > screenHeightUI - 64) {
            MapEditor.screen.y += panSpeed;
        }
        if (btnPos.y < 48) {
            MapEditor.screen.y -= panSpeed;
        }

        // pinned corner map + screen coords
        const pinned = platform.corners[pinnedIndex];
        const pinnedX_map = platform.x + pinned[0];
        const pinnedY_map = platform.y + pinned[1];
        const pinnedX_screen = mapToRange(pinnedX_map, MapEditor.screen.cornerX, MapEditor.screen.cornerX + MapEditor.screen.width, 0, screenWidthUI);
        const pinnedY_screen = mapToRange(
            pinnedY_map,
            MapEditor.screen.cornerY,
            MapEditor.screen.cornerY + MapEditor.screen.height,
            0,
            screenHeightUI,
        );

        // get drag vector from pinnedCorner(scren coords) -> buttonPos(screen coords)
        // that vector then needs to be converted back to map scale
        const scaleX = MapEditor.screen.width / screenWidthUI;
        const scaleY = MapEditor.screen.height / screenHeightUI;
        const rotated = MapEditor.resizeDragVector
            .set((btnPos.x - offsetX - pinnedX_screen) * scaleX, (btnPos.y - offsetY - pinnedY_screen) * scaleY)
            .rotate(-platform.angle);

        // set width and height using rotatedDragFromPinned
        platform.width = Math.round(widthSign * rotated.x);
        platform.height = Math.round(heightSign * rotated.y);

        // snapping and restricting size
        if (MapEditor.snapAmount > 0) {
            platform.width = Math.round(platform.width / MapEditor.snapAmount) * MapEditor.snapAmount;
            platform.height = Math.round(platform.height / MapEditor.snapAmount) * MapEditor.snapAmount;
        }

        platform.width = Math.max(platform.width, 6);
        platform.height = Math.max(platform.height, 6);

        // recompute new dragged corner offset
        const angleRad = platform.angleRad;
        const c = Math.cos(angleRad);
        const s = Math.sin(angleRad);

        // Offsets of all 4 corners relative to center (only one used per button)
        const cornerOffsets = [
            [(-platform.width / 2) * c - (platform.height / 2) * s, (-platform.width / 2) * s + (platform.height / 2) * c], // BL
            [(platform.width / 2) * c - (platform.height / 2) * s, (platform.width / 2) * s + (platform.height / 2) * c], // BR
            [(platform.width / 2) * c + (platform.height / 2) * s, (platform.width / 2) * s - (platform.height / 2) * c], // TR
            [(-platform.width / 2) * c + (platform.height / 2) * s, (-platform.width / 2) * s - (platform.height / 2) * c], // TL
        ];

        // The dragged corner (in map-space offset)
        const draggedCorner = cornerOffsets[cornerIndex];

        // Find the dragged corner’s new map position
        const draggedX_map = pinnedX_map + draggedCorner[0] * 2;
        const draggedY_map = pinnedY_map + draggedCorner[1] * 2;

        // Recenter platform between pinned and dragged corners
        platform.x = (pinnedX_map + draggedX_map) / 2;
        platform.y = (pinnedY_map + draggedY_map) / 2;

        // update platform center
        MapEditor.updatePlatformCorners(platform);

        // update size and position text
        this.updateSidePanel();
    },
};
