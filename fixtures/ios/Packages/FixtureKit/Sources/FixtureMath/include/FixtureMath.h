#ifndef FIXTURE_MATH_H
#define FIXTURE_MATH_H

#include <stdint.h>

uint64_t fixture_fnv1a(const char *bytes, uint64_t length);
double fixture_mean(const double *values, uint64_t count);

#endif
