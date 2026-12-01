const ui_strafeHelper = new uiElement(
    "display",

    () => {
        return /* HTML */ parseComponentIntoDomElement`
            <div id="ui_strafeHelper" class="hidden">
                <div id="strafeHandle">
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">
                        <circle fill="var(--uiForegroundColor)" cx="0" cy="8" r="8"></circle>
                    </svg>
                </div>
            </div>
        `;
    },

    () => {
        const touchX = TouchHandler.touches[0].x;
        const parentWidth = screenWidthUI > screenHeightUI ? screenWidthUI * 0.33 : screenWidthUI * 0.75;
        const parentLeft = midX_UI - parentWidth / 2;

        // relative position of touch inside the parent
        let rel = touchX - parentLeft;

        // wrap-around using modulo so it loops when going past edges
        rel = ((rel % parentWidth) + parentWidth) % parentWidth;

        // It would still be better to do this without any CSS transformations. Maybe dont use a DOM element at all. FIX
        ui_strafeHelper.domReference.firstElementChild.style.transform = `translateX(${rel}px)`;
    },
);
