#include "water_event_latch.h"

#include <cassert>

int main() {
    WaterEventLatch latch;
    assert(latch.confirm_alarm());
    for (int frame = 0; frame < 1000; ++frame) {
        assert(!latch.confirm_alarm());
    }
    latch.reset();
    assert(latch.confirm_alarm());
    assert(!latch.confirm_alarm());
    return 0;
}
