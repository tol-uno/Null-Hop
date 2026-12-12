const AudioHandler = {
    // use cordova file plugin to read mp3 data
    // use web audio to play sounds

    buttonSfxMap: {
        press: [0.25, 0.45, 0.65],
        release: [1.05, 1.25, 1.45],
        duration: 0.18, // gaps between sounds are 0.2s
    },

    init: async function () {
        this.audioContext = new AudioContext();

        // Fallback in case browser suspends audio until user input
        if (this.audioContext.state === "suspended") {
            const resume = () => {
                this.audioContext.resume();
            };
            document.addEventListener("touchend", resume, { once: true });
        }

        document.addEventListener("pause", () => this.audioContext?.suspend());
        document.addEventListener("resume", () => this.audioContext?.resume());

        this.sfxGainNode = this.audioContext.createGain();
        this.sfxGainNode.gain.value = 0; // starts silent before settings apply actual value
        this.sfxGainNode.connect(this.audioContext.destination);

        this.musicGainNode = this.audioContext.createGain();
        this.musicGainNode.gain.value = 0; // starts silent before settings apply actual value
        this.musicGainNode.connect(this.audioContext.destination);

        await this.createBuffers();
    },

    createBuffers: async function () {
        const [jump, splash, success, button] = await Promise.all([
            this.getAudioBuffer("JumpSFX.mp3"),
            this.getAudioBuffer("splash.mp3"),
            this.getAudioBuffer("success.mp3"),
            this.getAudioBuffer("buttonPressRelease.mp3"),
        ]);

        this.JumpSFXBuffer = jump;
        this.splashBuffer = splash;
        this.successBuffer = success;
        this.buttonBuffer = button;
    },

    getAudioBuffer: async function (fileName) {
        const arrayBuffer = await readFile("local", "assets/audio/", fileName, "arraybuffer");
        const audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
        return audioBuffer;
    },

    playAudio: function (audioBuffer, options = {}) {
        // options: {loop: true, volume: 0.5, offset, duration, channel: "sfx"|"music"}
        const bufferSource = this.audioContext.createBufferSource();
        bufferSource.buffer = audioBuffer;
        bufferSource.loop = options.loop || false;

        // Optional per-sound volume (default to 1.0 = full volume)
        const individualGainNode = this.audioContext.createGain();
        individualGainNode.gain.value = options.volume !== undefined ? options.volume : 1.0;

        // Connect: source -> individual gain -> channel gain ( -> destination already connected in init)
        const channelGainNode = options.channel === "music" ? this.musicGainNode : this.sfxGainNode; // defaults to sfx channel
        bufferSource.connect(individualGainNode).connect(channelGainNode);

        const offset = options.offset || 0;
        if (options.duration) {
            bufferSource.start(0, offset, options.duration); // 0 is the "when" param. it starts playing immediately
        } else {
            bufferSource.start(0, offset);
        }

        if (!options.loop) {
            bufferSource.onended = () => {
                bufferSource.disconnect();
                individualGainNode.disconnect();
            };
        }

        return bufferSource;
    },

    playLoopedMusic: async function (fileName) {
        // Stop and clean up any currently playing music
        if (this.currentMusicSource) {
            this.currentMusicSource.stop();
            this.currentMusicSource.disconnect();
            this.currentMusicSource = null;
        }

        // Load and decode audio file
        const musicBuffer = await this.getAudioBuffer(fileName);

        // Play the new music loop
        this.currentMusicSource = this.playAudio(musicBuffer, { loop: true, channel: "music" });
    },

    setSfxVolume: function (value) {
        this.sfxGainNode.gain.setTargetAtTime(value, this.audioContext.currentTime, 0.1);
    },

    setMusicVolume: function (value) {
        this.musicGainNode.gain.setTargetAtTime(value, this.audioContext.currentTime, 0.1);
    },

    playButtonPressRelease(type) {
        // type "press" or "release"
        const offsets = this.buttonSfxMap[type];
        const offset = offsets[Math.floor(Math.random() * offsets.length)]; // select random index from array

        this.playAudio(this.buttonBuffer, { offset, duration: this.buttonSfxMap.duration });
    },
};
