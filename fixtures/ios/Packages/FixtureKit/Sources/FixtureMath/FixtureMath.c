#include "FixtureMath.h"

uint64_t fixture_fnv1a(const char *bytes, uint64_t length) {
    uint64_t hash = 1469598103934665603ULL;
    for (uint64_t i = 0; i < length; i++) {
        hash ^= (unsigned char)bytes[i];
        hash *= 1099511628211ULL;
    }
    return hash;
}

double fixture_mean(const double *values, uint64_t count) {
    if (count == 0) return 0;
    double sum = 0;
    for (uint64_t i = 0; i < count; i++) sum += values[i];
    return sum / (double)count;
}
