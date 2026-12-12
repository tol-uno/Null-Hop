const slider_sfxVolume = new uiElement(
    "slider",

    () => {
        return /* HTML */ parseComponentIntoDomElement`
            <div id="slider_sfxVolume" class="slider" data-min="0" data-max="1" data-step="0.1" data-value="0.5" data-touchid="">
                <div class="label">Sound Effects Volume: <span>000</span></div>
                <div class="track">
                    <div class="handle" style="--pos: 50%"></div>
                </div>
            </div>
        `;
    },

    (options) => {
        if (options?.sync) {
            UserInterface.setSliderValue(slider_sfxVolume, UserInterface.settings.sfxVolume);
            return;
        }

        UserInterface.settings.sfxVolume = UserInterface.getSliderValue(slider_sfxVolume);
        AudioHandler.setSfxVolume(UserInterface.settings.sfxVolume);
        UserInterface.writeSettings();
    },
);
