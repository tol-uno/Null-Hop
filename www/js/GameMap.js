const GameMap = {
    platforms: null,
    walls: null,
    endZones: null,
    platformsToCheck: null, // nearby platforms (non-wall) to check for collision when landing
    wallsToCheck: null, // nearby walls to check for collisions with
    endZonesToCheck: null,
    name: null,

    initMap: async function (name, isCustom = false) {
        this.platforms = [];
        this.walls = [];
        this.endZones = [];
        this.platformsToCheck = [];
        this.wallsToCheck = [];
        this.endZonesToCheck = [];
        this.playerStart = null;
        this.style = null;
        this.checkpoints = [];

        this.name = name;

        let mapDataRaw;
        if (isCustom) {
            // load from custom map directory on device
            mapDataRaw = await readFile("device", "maps", name + ".json", "text");
        } else {
            // load from normal local files
            mapDataRaw = await readFile("local", "assets/maps/", name + ".json", "text");
        }

        this.parseMapData(JSON.parse(mapDataRaw)); // sets up platforms, style, checkpoints, and lists to check collisions against

        Player.initPlayer(this.playerStart.x, this.playerStart.y, this.playerStart.angle);

        document.getElementById("webgl-canvas").classList.remove("hidden");

        UserInterface.switchToUiGroup(UserInterface.uiGroup_inLevel);
        UserInterface.determineButtonColor(this.style.backgroundColor);

        // set record text in timer box
        ui_timerBox.domReference.children[1].textContent = `Record: ${UserInterface.secondsToMinutes(
            UserInterface.records[name] == null ? 0 : UserInterface.records[name],
        )}`;

        // switch to low gravity for maps with moon in the name
        if (name.toLowerCase().includes("moon")) {
            gravity = 300;
        } else {
            gravity = 500;
        }

        renderer.setEditorMode(false); // let renderer know that GameMap will stay static so it can optimize for that
        renderer.setOverlayColor(UserInterface.foregroundColor);
        renderer.setMapData(this);
        renderer.setSelectedPlatforms([]);

        UserInterface.gamestate = 6; // switch to in level
    },

    parseMapData: function (jsonData) {
        this.playerStart = jsonData.playerStart;
        this.style = jsonData.style;
        this.checkpoints = jsonData.checkpoints; // returns an object

        // Build the lists that are used for collision checks
        // Each platform contains its local corners and hypotenuse
        for (const platform of jsonData.platforms) {
            // LOOP THROUGH PLATFORMS TO POPULATE platforms, walls, AND endzone ARRAYS
            setPlatformGlobalCorners(platform);
            this.platforms.push(platform);
            if (platform.wall) {
                this.walls.push(platform);
            }
            if (platform.endzone) {
                this.endZones.push(platform);
            }
        }
    },

    update: function () {
        // Update the nearby-platform lists used for collision checks
        // Platforms close enough for the player to actually collide with need to be kept
        this.platformsToCheck.length = 0;
        this.wallsToCheck.length = 0;
        this.endZonesToCheck.length = 0;

        const playerX = Player.x;
        const playerY = Player.y;

        // Player's collision polygon is 32x32, so its half-diagonal is about 23.
        // A platform only matters if its bounding circle overlaps the player by this margin.
        const NEARBY_MARGIN = 32;

        // NON-WALL platforms near the player (used for landing checks)
        for (const platform of this.platforms) {
            if (platform.wall) {
                continue;
            }

            const hypotenuse = platform.hypotenuse;
            if (Math.abs(platform.x - playerX) < hypotenuse + NEARBY_MARGIN && Math.abs(platform.y - playerY) < hypotenuse + NEARBY_MARGIN) {
                this.platformsToCheck.push(platform);
            }
        }

        // Walls close enough to collide with the player
        for (const wall of this.walls) {
            const hypotenuse = wall.hypotenuse;
            if (Math.abs(wall.x - playerX) < hypotenuse + NEARBY_MARGIN && Math.abs(wall.y - playerY) < hypotenuse + NEARBY_MARGIN) {
                this.wallsToCheck.push(wall);
            }
        }

        // End zones near the player
        for (const endzone of this.endZones) {
            const hypotenuse = endzone.hypotenuse;
            if (Math.abs(endzone.x - playerX) < hypotenuse + NEARBY_MARGIN && Math.abs(endzone.y - playerY) < hypotenuse + NEARBY_MARGIN) {
                this.endZonesToCheck.push(endzone);
            }
        }
    },
};
