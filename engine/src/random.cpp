#include "udeshi/random.hpp"

#include <array>
#include <cmath>
#include <cstddef>
#include <stdexcept>

namespace udeshi {
namespace {

// ln(2) split in two (as in fdlibm): the high part has only 32 significant bits, so
// exponent * kLn2High is exact for every double's exponent, and kLn2Low carries the rest.
constexpr double kLn2High = 6.93147180369123816490e-01;
constexpr double kLn2Low = 1.90821492927058770002e-10;
constexpr double kHalfSqrt2 = 1.4142135623730951 / 2.0;
constexpr double kInverse2Pow53 = 1.0 / 9007199254740992.0;

constexpr double kExpOverflow = 709.782712893384;    // Just below ln(DBL_MAX).
constexpr double kExpUnderflow = -745.1332191019412;  // Below this, exp rounds to zero.

// 1/15!, 1/14!, ..., 1/2! (every factorial up to 15! is an exact double).
constexpr std::array<double, 14> kInverseFactorials = [] {
  std::array<double, 14> inverse{};
  double factorial = 1.0;
  for (std::size_t k = 2; k <= 15; ++k) {
    factorial *= static_cast<double>(k);
    inverse[15 - k] = 1.0 / factorial;
  }
  return inverse;
}();

}  // namespace

double deterministic_log(double x) {
  if (!(x > 0.0 && std::isfinite(x))) {
    throw std::invalid_argument("deterministic_log: argument must be positive and finite");
  }
  int exponent = 0;
  double mantissa = std::frexp(x, &exponent);  // x = mantissa * 2^exponent, mantissa in [0.5, 1).
  if (mantissa < kHalfSqrt2) {
    mantissa *= 2.0;
    --exponent;
  }
  const double s = (mantissa - 1.0) / (mantissa + 1.0);
  const double z = s * s;
  double series = 0.0;
  for (int k = 27; k > 1; k -= 2) {  // z^13 / 29 < 1e-21: far below double precision.
    series = series * z + 1.0 / k;
  }
  const double e = exponent;
  return e * kLn2High + (2.0 * s + (2.0 * s * z * series + e * kLn2Low));
}

double deterministic_exp(double x) {
  if (std::isnan(x)) {
    throw std::invalid_argument("deterministic_exp: argument is NaN");
  }
  if (x > kExpOverflow) {
    throw std::overflow_error("deterministic_exp: result overflows");
  }
  if (x < kExpUnderflow) {
    return 0.0;
  }
  // Rounds half to even in the default rounding mode, which nothing here changes.
  const double k = std::nearbyint(x / (kLn2High + kLn2Low));
  const double r = (x - k * kLn2High) - k * kLn2Low;
  double poly = 0.0;
  for (const double coefficient : kInverseFactorials) {
    poly = poly * r + coefficient;
  }
  return std::ldexp(1.0 + (r + r * r * poly), static_cast<int>(k));
}

std::uint64_t RandomStream::next_u64() noexcept {
  std::uint64_t z = (state_ += 0x9E3779B97F4A7C15ULL);
  z = (z ^ (z >> 30)) * 0xBF58476D1CE4E5B9ULL;
  z = (z ^ (z >> 27)) * 0x94D049BB133111EBULL;
  return z ^ (z >> 31);
}

double RandomStream::random() noexcept {
  return static_cast<double>(next_u64() >> 11) * kInverse2Pow53;
}

double RandomStream::uniform(double low, double high) {
  if (!(low <= high)) {
    throw std::invalid_argument("uniform: low must not exceed high");
  }
  return low + (high - low) * random();
}

bool RandomStream::bernoulli(double probability) {
  if (!(0.0 <= probability && probability <= 1.0)) {
    throw std::invalid_argument("bernoulli: probability must lie in [0, 1]");
  }
  return random() < probability;
}

double RandomStream::exponential(double rate) {
  if (!(rate > 0.0)) {
    throw std::invalid_argument("exponential: rate must be positive");
  }
  return -deterministic_log(1.0 - random()) / rate;  // 1 - U lies in (0, 1].
}

double RandomStream::normal(double mean, double stddev) {
  if (!(stddev >= 0.0)) {
    throw std::invalid_argument("normal: stddev must be non-negative");
  }
  while (true) {
    const double u = 2.0 * random() - 1.0;
    const double v = 2.0 * random() - 1.0;
    const double s = u * u + v * v;
    if (0.0 < s && s < 1.0) {
      return mean + stddev * u * std::sqrt(-2.0 * deterministic_log(s) / s);
    }
  }
}

}  // namespace udeshi
