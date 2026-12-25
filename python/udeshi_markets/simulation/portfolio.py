"""Portfolio accounting: cash, positions and profit and loss, kept by the kernel for every
participant from the trades the exchange executes.

Every amount is exact. A trade moves q * p * tick of cash from the buyer to the seller and q
shares the other way, so across all participants cash and shares are conserved exactly, with no
rounding drift however long the run.

Inside, amounts are Python integers counting a unit that divides every tick size and the initial
cash (a common denominator), so booking a trade is integer arithmetic. Only an average cost can
fall between units, and it is kept as a fraction in lowest terms. What is handed out is always a
``fractions.Fraction`` of currency.

Profit and loss uses the average-cost method:
* Buying into a long position (or selling into a short one) adds to the position's cost basis.
* Reducing a position realizes (price - average cost) * quantity closed, with the sign of the
  position. A trade that crosses zero closes the old position and opens the new one at the
  trade price.
* Unrealized P&L is sum(position * mark - cost basis). Realized + unrealized always equals
  equity - initial cash, where equity = cash + sum(position * mark).
"""

from __future__ import annotations

import math
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal
from fractions import Fraction

from udeshi_markets._engine import Side


def exact_tick(tick_size: float) -> Fraction:
    """The tick size as the decimal it was written as (0.05, not 0.05000000000000000277...)."""
    return Fraction(Decimal(repr(tick_size)))


@dataclass(slots=True)
class Position:
    """One instrument's position record, as handed out: a copy, in currency."""

    quantity: int = 0  # Positive: long. Negative: short.
    cost: Fraction = Fraction(0)  # Cost basis of the open position (same sign as quantity).
    realized: Fraction = Fraction(0)
    bought: int = 0
    sold: int = 0
    buy_notional: Fraction = Fraction(0)
    sell_notional: Fraction = Fraction(0)
    trades: int = 0
    closing_trades: int = 0  # Fills that reduced the position.
    winning_trades: int = 0  # Closing fills that realized a profit (> 0).

    @property
    def average_price(self) -> Fraction | None:
        """Average cost per share of the open position, in currency."""
        return self.cost / self.quantity if self.quantity else None


class _Holding:
    """One instrument's position as booked: amounts in the portfolio's unit."""

    __slots__ = (
        "bought",
        "buy_notional",
        "closing_trades",
        "cost",
        "cost_denominator",
        "quantity",
        "sell_notional",
        "sold",
        "trades",
        "winning_trades",
    )

    def __init__(self) -> None:
        self.quantity = 0
        # The cost basis is cost / cost_denominator, in lowest terms.
        self.cost = 0
        self.cost_denominator = 1
        self.bought = self.sold = 0
        self.buy_notional = self.sell_notional = 0
        self.trades = self.closing_trades = self.winning_trades = 0


class Portfolio:
    """One participant's cash and positions. Mutated only by the kernel."""

    __slots__ = ("_cash", "_holdings", "_initial_cash", "_ticks", "_units")

    def __init__(self, initial_cash: Fraction, tick_sizes: Sequence[Fraction]) -> None:
        self._initial_cash = initial_cash
        # Units per currency unit: every amount but an average cost is a whole number of them.
        self._units = math.lcm(initial_cash.denominator, *(tick.denominator for tick in tick_sizes))
        self._cash = int(initial_cash * self._units)
        self._ticks = tuple(int(tick * self._units) for tick in tick_sizes)
        self._holdings = [_Holding() for _ in self._ticks]

    def apply_fill(self, instrument: int, side: Side, price: int, quantity: int) -> None:
        """Books one execution at ``price`` ticks."""
        if quantity <= 0:
            raise ValueError("fill quantity must be positive")
        holding = self._holdings[instrument]
        unit = self._ticks[instrument] * price  # Per share.
        notional = unit * quantity
        holding.trades += 1
        if side is Side.BUY:
            signed = quantity
            holding.bought += quantity
            holding.buy_notional += notional
            self._cash -= notional
        else:
            signed = -quantity
            holding.sold += quantity
            holding.sell_notional += notional
            self._cash += notional

        held = holding.quantity
        after = held + signed
        holding.quantity = after
        if held == 0 or (held > 0) == (signed > 0):  # Opening or adding to the position.
            holding.cost += unit * signed * holding.cost_denominator
            return
        holding.closing_trades += 1
        # The P&L realized per share, unit - average cost for a long position and the opposite
        # for a short one, has the sign of unit * held - cost in both cases.
        if unit * held * holding.cost_denominator > holding.cost:
            holding.winning_trades += 1
        if after == 0 or (after > 0) != (held > 0):
            # Closed, or crossed zero: the rest opens a position the other way.
            holding.cost = unit * after
            holding.cost_denominator = 1
            return
        # Reduced: the shares left keep their average cost, so cost *= after / held. Cancelling
        # the common factors crosswise keeps the result in lowest terms.
        common = math.gcd(after, held)
        kept, of = abs(after) // common, abs(held) // common
        left = math.gcd(holding.cost, of)
        right = math.gcd(kept, holding.cost_denominator)
        holding.cost = holding.cost // left * (kept // right)
        holding.cost_denominator = holding.cost_denominator // right * (of // left)

    def apply_self_trade(self, instrument: int, price: int, quantity: int) -> None:
        """Books a trade between two of this participant's own orders. Nothing changes hands,
        so cash, position, cost basis and realized P&L stay as they are. Only the activity
        counters move: two fills, quantity bought and sold."""
        if quantity <= 0:
            raise ValueError("fill quantity must be positive")
        holding = self._holdings[instrument]
        notional = self._ticks[instrument] * price * quantity
        holding.trades += 2
        holding.bought += quantity
        holding.sold += quantity
        holding.buy_notional += notional
        holding.sell_notional += notional

    # ---- Read access ------------------------------------------------------------------------
    @property
    def initial_cash(self) -> Fraction:
        return self._initial_cash

    @property
    def cash(self) -> Fraction:
        return Fraction(self._cash, self._units)

    @property
    def cash_float(self) -> float:
        """``float(cash)`` without building the fraction (both are correctly rounded)."""
        return self._cash / self._units

    def position(self, instrument: int) -> int:
        return self._holdings[instrument].quantity

    def positions(self) -> list[int]:
        """The position in every instrument."""
        return [holding.quantity for holding in self._holdings]

    def details(self, instrument: int) -> Position:
        """A copy of the instrument's position record."""
        h = self._holdings[instrument]
        units, denominator = self._units, h.cost_denominator
        # What the sales brought in less what the purchases cost is the realized P&L, once the
        # cost of the shares still held is added back.
        realized = (h.sell_notional - h.buy_notional) * denominator + h.cost
        return Position(
            h.quantity,
            Fraction(h.cost, denominator * units),
            Fraction(realized, denominator * units),
            h.bought,
            h.sold,
            Fraction(h.buy_notional, units),
            Fraction(h.sell_notional, units),
            h.trades,
            h.closing_trades,
            h.winning_trades,
        )

    @property
    def instrument_count(self) -> int:
        return len(self._holdings)

    def realized_pnl(self) -> Fraction:
        return self.cash - self._initial_cash + self._cost()  # As in ``details``, in total.

    def unrealized_pnl(self, marks: Sequence[int | Fraction]) -> Fraction:
        """Open positions valued at ``marks`` (ticks, one per instrument; a midprice can be a
        half tick, so marks may be fractions) less their cost."""
        return self.market_value(marks) - self._cost()

    def market_value(self, marks: Sequence[int | Fraction]) -> Fraction:
        return self._value(marks, [holding.quantity for holding in self._holdings])

    def equity(self, marks: Sequence[int | Fraction]) -> Fraction:
        return self.cash + self.market_value(marks)

    def total_pnl(self, marks: Sequence[int | Fraction]) -> Fraction:
        return self.equity(marks) - self._initial_cash

    def gross_exposure(self, marks: Sequence[int | Fraction]) -> Fraction:
        """Sum of |position| * mark: the capital at risk in open positions."""
        return self._value(marks, [abs(holding.quantity) for holding in self._holdings])

    def trade_count(self) -> int:
        return sum(holding.trades for holding in self._holdings)

    def filled_quantity(self) -> int:
        """Shares bought and sold, in all instruments."""
        return sum(holding.bought + holding.sold for holding in self._holdings)

    def _cost(self) -> Fraction:
        """The cost basis of all open positions, in currency."""
        whole = 0
        rest = Fraction(0)
        for holding in self._holdings:
            if holding.cost_denominator == 1:
                whole += holding.cost
            else:
                rest += Fraction(holding.cost, holding.cost_denominator)
        return (rest + whole) / self._units

    def _value(self, marks: Sequence[int | Fraction], quantities: Sequence[int]) -> Fraction:
        """The sum of quantity * mark, in currency."""
        denominator = math.lcm(*(mark.denominator for mark in marks))
        total = sum(
            tick * quantity * mark.numerator * (denominator // mark.denominator)
            for tick, quantity, mark in zip(self._ticks, quantities, marks, strict=True)
            if quantity
        )
        return Fraction(total, denominator * self._units)


class PortfolioView:
    """Read-only access to a participant's own portfolio (what its context hands out)."""

    __slots__ = ("_portfolio",)

    def __init__(self, portfolio: Portfolio) -> None:
        self._portfolio = portfolio

    @property
    def cash(self) -> Fraction:
        return self._portfolio.cash

    @property
    def initial_cash(self) -> Fraction:
        return self._portfolio.initial_cash

    @property
    def cash_float(self) -> float:
        return self._portfolio.cash_float

    def position(self, instrument: int) -> int:
        return self._portfolio.position(instrument)

    def positions(self) -> list[int]:
        return self._portfolio.positions()

    def details(self, instrument: int) -> Position:
        return self._portfolio.details(instrument)

    def realized_pnl(self) -> Fraction:
        return self._portfolio.realized_pnl()

    def unrealized_pnl(self, marks: Sequence[int | Fraction]) -> Fraction:
        return self._portfolio.unrealized_pnl(marks)

    def equity(self, marks: Sequence[int | Fraction]) -> Fraction:
        return self._portfolio.equity(marks)

    def total_pnl(self, marks: Sequence[int | Fraction]) -> Fraction:
        return self._portfolio.total_pnl(marks)

    def trade_count(self) -> int:
        return self._portfolio.trade_count()

    def filled_quantity(self) -> int:
        return self._portfolio.filled_quantity()
