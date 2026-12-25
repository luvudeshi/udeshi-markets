#pragma once

// Deterministic, platform-independent random numbers for the simulation layer.
//
// Simulations must be exactly reproducible from a seed on any machine. Library distributions
// (<random>) differ between standard libraries, and transcendental functions (std::log,
// std::exp) differ in the last bits between C math libraries. Everything here is therefore built
// from SplitMix64 words and IEEE-754 operations that are exactly rounded everywhere (+ - * / and
// sqrt), plus std::frexp and std::ldexp, which are exact. The build never contracts a * b + c
// into a fused multiply-add (-ffp-contract=off, CMakeLists.txt), which would change the rounding.
//
// python/tests/test_rng.py holds a pure-Python implementation of the same algorithms and
// compares the two bit for bit.

#include <cstdint>

namespace udeshi {

// Natural logarithm, within 2 ulps of the true value for positive finite x; throws
// std::invalid_argument otherwise. Uses x = m * 2^e with m in [sqrt(1/2), sqrt(2)), then
// ln(m) = 2 atanh(s) = 2s + 2s * z * (1/3 + z/5 + z^2/7 + ...) with s = (m-1)/(m+1) and
// z = s^2 < 0.0295. The series is evaluated in Horner form, smallest term first, and e * ln(2)
// is added in two parts, so rounding errors do not accumulate.
[[nodiscard]] double deterministic_log(double x);

// e^x, within 2 ulps. Uses x = k ln(2) + r with |r| <= ln(2)/2, where k ln(2) is subtracted in
// two parts so that the reduction is exact, then a degree-15 Taylor polynomial for e^r in Horner
// form, then an exact scaling by 2^k. Throws std::invalid_argument for NaN and
// std::overflow_error above ln(DBL_MAX); gives 0 where the result rounds to zero.
[[nodiscard]] double deterministic_exp(double x);

// SplitMix64 (Steele, Lea and Flood, 2014) with platform-independent distributions. Invalid
// parameters throw std::invalid_argument before anything is drawn.
class RandomStream {
 public:
  explicit RandomStream(std::uint64_t seed) noexcept : state_(seed) {}

  // A stream seeded with another's state continues from the same point.
  [[nodiscard]] std::uint64_t state() const noexcept { return state_; }

  std::uint64_t next_u64() noexcept;
  // Uniform on [0, 1) with 53 bits of resolution.
  double random() noexcept;
  double uniform(double low, double high);
  bool bernoulli(double probability);
  // Mean 1 / rate, by inversion.
  double exponential(double rate);
  // The Marsaglia polar method: needs only a logarithm and the exact square root.
  double normal(double mean, double stddev);

 private:
  std::uint64_t state_;
};

}  // namespace udeshi
