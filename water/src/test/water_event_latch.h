#pragma once

class WaterEventLatch {
public:
    bool confirm_alarm() {
        if (latched_) return false;
        latched_ = true;
        return true;
    }

    void reset() {
        latched_ = false;
    }

    bool latched() const {
        return latched_;
    }

private:
    bool latched_ = false;
};
