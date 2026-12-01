class Averager {
    constructor(maxFramesSampled) {
        this.maxFramesSampled = maxFramesSampled;
        this.frames = [];
        this.sum = 0;
    }

    pushValue(value) {
        this.frames.push(value);
        this.sum += value;

        if (this.frames.length > this.#getCapacity) {
            // adds new value to frames[] & removes oldest (if theres more then max allowed frames in array)
            this.sum -= this.frames.shift();
        }
    }

    getAverage() {
        if (this.frames.length === 0) return 0;
        return this.sum / this.frames.length;
    }

    fillWithNewValue(value) {
        const capacity = this.#getCapacity();
        this.frames.length = capacity;
        this.frames.fill(value);
        this.sum = value * capacity;
    }

    #getCapacity() {
        return Number.isFinite(dt) && dt > 0 ? Math.max(1, Math.floor(this.maxFramesSampled / 60 / dt)) : this.maxFramesSampled;
    }

    clear() {
        this.frames = [];
        this.sum = 0;
    }
}
