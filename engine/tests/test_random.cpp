#include <gtest/gtest.h>

#include <cmath>
#include <limits>
#include <stdexcept>

#include "udeshi/random.hpp"

namespace udeshi {
namespace {

// The values pinned in python/tests/test_rng.py: a change breaks the reproducibility of every
// recorded simulation. The full bit-for-bit comparison with the reference is there as well.
TEST(RandomTest, StreamsArePinned) {
  RandomStream words(42);
  EXPECT_EQ(words.next_u64(), 13679457532755275413ULL);
  EXPECT_EQ(words.next_u64(), 2949826092126892291ULL);
  EXPECT_EQ(words.next_u64(), 5139283748462763858ULL);

  RandomStream uniform(2024);
  EXPECT_EQ(uniform.uniform(-1.0, 1.0), 0.24553107329221935);
  EXPECT_EQ(uniform.uniform(-1.0, 1.0), -0.8055361830246146);
}

TEST(RandomTest, LogAndExpAreAccurate) {
  EXPECT_EQ(deterministic_log(1.0), 0.0);
  EXPECT_EQ(deterministic_exp(0.0), 1.0);
  for (double x = 1e-300; x < 1e300; x *= 7.3) {
    const double expected = std::log(x);
    EXPECT_NEAR(deterministic_log(x), expected, 4e-16 * std::abs(expected) + 1e-300);
    EXPECT_NEAR(deterministic_exp(expected) / std::exp(expected), 1.0, 1e-15);
  }
  EXPECT_EQ(deterministic_exp(-746.0), 0.0);
}

TEST(RandomTest, InvalidArgumentsThrow) {
  const double nan = std::numeric_limits<double>::quiet_NaN();
  const double infinity = std::numeric_limits<double>::infinity();
  for (const double x : {0.0, -1.0, infinity, nan}) {
    EXPECT_THROW(static_cast<void>(deterministic_log(x)), std::invalid_argument);
  }
  EXPECT_THROW(static_cast<void>(deterministic_exp(nan)), std::invalid_argument);
  EXPECT_THROW(static_cast<void>(deterministic_exp(710.0)), std::overflow_error);
  RandomStream stream(1);
  EXPECT_THROW(stream.uniform(2.0, 1.0), std::invalid_argument);
  EXPECT_THROW(stream.bernoulli(nan), std::invalid_argument);
  EXPECT_THROW(stream.exponential(0.0), std::invalid_argument);
  EXPECT_THROW(stream.normal(0.0, -1.0), std::invalid_argument);
  EXPECT_EQ(stream.next_u64(), RandomStream(1).next_u64());  // Nothing was drawn.
}

}  // namespace
}  // namespace udeshi
