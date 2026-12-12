const slider_musicVolume = new uiElement(
    "slider",

    () => {
        return /* HTML */ parseComponentIntoDomElement`
            <div id="slider_musicVolume" class="slider" data-min="0" data-max="1" data-step="0.1" data-value="0.5" data-touchid="">
                <div class="label">Music Volume: <span>000</span></div>
                <div class="track">
                    <div class="handle" style="--pos: 50%"></div>
                </div>
            </div>
        `;
    },

    (options) => {
        if (options?.sync) {
            UserInterface.setSliderValue(slider_musicVolume, UserInterface.settings.musicVolume);
            return;
        }

        UserInterface.settings.musicVolume = UserInterface.getSliderValue(slider_musicVolume);
        AudioHandler.setMusicVolume(UserInterface.settings.musicVolume);
        UserInterface.writeSettings();
    },
);
