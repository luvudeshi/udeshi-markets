"""Deterministic, platform-independent random number generation.

Simulations must be exactly reproducible from a seed on any machine. Two common sources of
irreproducibility are avoided here:

* Library-defined distributions (``random.gauss``, NumPy ``Generator`` methods) may change
  their algorithms between versions.
* Transcendental functions (``math.log``, ``math.cos``) come from the platform's C math library
  and can differ in the last bits between operating systems.

The generator therefore draws raw 64-bit words from SplitMix64 and builds every distribution
from IEEE-754 operations that are exactly rounded everywhere (``+ - * /`` and ``sqrt``), with a
self-contained natural logarithm. Same seed and same call sequence give bit-identical results on
every platform and Python version.

The arithmetic runs in the engine (engine/include/udeshi/random.hpp describes the algorithms),
because agents draw several numbers per decision and each took microseconds of Python. The same
algorithms in pure Python are the tests' reference, compared bit for bit.
"""

import hashlib
import struct
from collections.abc import Sequence
from typing import Final, TypeVar

from udeshi_markets._engine import RandomStream, deterministic_exp, deterministic_log

_MASK64: Final = (1 << 64) - 1

T = TypeVar("T")


class DeterministicRng(RandomStream):
    """SplitMix64 generator with platform-independent distributions: ``random``, ``uniform``,
    ``bernoulli``, ``exponential`` and ``normal`` from the engine, and those below."""

    __slots__ = ()

    def __init__(self, seed: int) -> None:
        _check_seed(seed)
        super().__init__(seed)

    @classmethod
    def derive(cls, seed: int, *stream: int | str) -> "DeterministicRng":
        """An independent generator for a named stream (e.g. one per participant). Labels are
        encoded with their type, so the int 3 and the string "3" name different streams."""
        _check_seed(seed)
        hasher = hashlib.blake2b(digest_size=8)
        hasher.update(struct.pack("<Q", seed))
        for label in stream:
            if isinstance(label, bool) or not isinstance(label, int | str):
                raise TypeError(f"stream labels must be int or str, not {type(label).__name__}")
            encoded = (b"i" if isinstance(label, int) else b"s") + str(label).encode()
            hasher.update(struct.pack("<I", len(encoded)))
            hasher.update(encoded)
        return cls(int.from_bytes(hasher.digest(), "little"))

    def randint(self, low: int, high: int) -> int:
        """Uniform integer in [low, high] (inclusive), without modulo bias."""
        if low > high:
            raise ValueError("randint: low must not exceed high")
        span = high - low + 1
        if span > 1 << 64:
            raise ValueError("randint: range wider than 2**64")
        if span & (span - 1) == 0:  # Power of two: take the low bits directly.
            return low + (self.next_u64() & (span - 1))
        limit = (1 << 64) - ((1 << 64) % span)  # Largest multiple of span not above 2**64.
        while True:
            value = self.next_u64()
            if value < limit:
                return low + value % span

    def choice(self, items: Sequence[T]) -> T:
        if not items:
            raise ValueError("choice: empty sequence")
        return items[self.randint(0, len(items) - 1)]


def _check_seed(seed: int) -> None:
    if not 0 <= seed <= _MASK64:
        raise ValueError("seed must be an integer in [0, 2**64)")


__all__ = ["DeterministicRng", "deterministic_exp", "deterministic_log"]
