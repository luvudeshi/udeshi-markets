"""A reference client for the stream, in both formats: what a terminal would hold after
receiving these messages. The compact format's decoder is written from docs/api.md, not from
the encoder, so the two can disagree."""

from __future__ import annotations

from typing import Any

Message = dict[str, Any]

LEVEL = ("price", "price_ticks", "quantity", "orders", "cumulative_quantity")
TRADE = (
    "trade_id", "time_seconds", "price", "price_ticks", "quantity", "aggressor_side", "buyer",
    "seller",
)  # fmt: skip
BAR = (
    "start_seconds", "end_seconds", "open", "high", "low", "close", "volume", "trade_count",
    "vwap",
)  # fmt: skip


def rows(columns: tuple[str, ...], values: list[list[Any]]) -> list[Message]:
    return [dict(zip(columns, row, strict=True)) for row in values]


def trades(values: list[list[Any]]) -> list[Message]:
    decoded = rows(TRADE, values)
    for trade in decoded:
        trade["aggressor_side"] = {1: "buy", -1: "sell"}[trade["aggressor_side"]]
    return decoded


def book(symbol: str, fields: Message) -> Message:
    sides = {side: rows(LEVEL, fields[side]) for side in ("bids", "asks")}
    return {"symbol": symbol, **fields, **sides}


class Client:
    """The state after applying messages: format 1's one at a time, or format 2's by frame."""

    def __init__(self) -> None:
        self.status: Message = {}
        self.markets: dict[str, Message] = {}
        self.books: dict[str, Message] = {}
        self.trades: dict[str, list[Message]] = {}
        self.bars: dict[str, dict[float, Message]] = {}  # By start time; format 1: closed only.
        self.agents: dict[int, Message] = {}
        self.news: list[Message] = []
        self.events: list[Message] = []
        self.focus: str | None = None
        self.run: int | None = None
        self.closed = False

    def apply(self, message: Message) -> None:
        """One format 1 message."""
        body = {k: v for k, v in message.items() if k != "type"}
        match message["type"]:
            case "snapshot":
                self.status = message["simulation"]
                self.agents = {agent["id"]: agent for agent in message["agents"]}
                self.news = list(message["news"])
                self.events = list(message["events"])
                for market in message["markets"]:
                    symbol = market["symbol"]
                    self.markets[symbol] = market["market"]
                    self.books[symbol] = market["book"]
                    self.trades[symbol] = list(market["trades"])
                    self.bars[symbol] = {bar["start_seconds"]: bar for bar in market["bars"]}
            case "simulation":
                self.status = body
            case "book":
                self.books[message["symbol"]] = body
            case "market":
                self.markets[message["symbol"]] = body
            case "trades":
                self.trades[message["symbol"]] += message["trades"]
            case "bars":
                self.bars[message["symbol"]] |= {b["start_seconds"]: b for b in message["bars"]}
            case "agents":
                self.agents = {agent["id"]: agent for agent in message["agents"]}
            case "news":
                self.news.append(body)
            case "event":  # A new one, or one held already with another reaction.
                others = [event for event in self.events if event["id"] != body["id"]]
                self.events = sorted([*others, body], key=lambda event: event["id"])
            case "closed":
                self.closed = True
            case other:
                raise AssertionError(f"unknown message {other}")

    def apply_frame(self, frame: list[Message]) -> None:
        """One format 2 frame."""
        for message in frame:
            self._apply_compact(message)

    def _apply_compact(self, message: Message) -> None:
        body = {k: v for k, v in message.items() if k != "type"}
        match message["type"]:
            case "snapshot":
                self.run = message["run"]
                self.status = message["simulation"]
                self.agents = {agent["id"]: agent for agent in message["agents"]}
                self.news = list(message["news"])
                self.events = list(message["events"])
                self.books, self.bars = {}, {}
                for market in message["markets"]:
                    self.markets[market["symbol"]] = market["market"]
                    self.trades[market["symbol"]] = trades(market["trades"])
                self._look_at(message["focus"])
            case "focus":
                self._look_at(message)
            case "simulation":
                self.status = {**self.status, **body}
            case "book":
                self.books[message["symbol"]] = book(message["symbol"], body)
            case "market":
                self.markets[message["symbol"]] = {**self.markets[message["symbol"]], **body}
            case "trades":
                self.trades[message["symbol"]] += trades(message["trades"])
            case "bars":
                bars = {bar["start_seconds"]: bar for bar in rows(BAR, message["bars"])}
                self.bars[message["symbol"]] |= bars
            case "agents":
                for agent in message["agents"]:
                    self.agents[agent["id"]] = {**self.agents[agent["id"]], **agent}
            case _:
                self.apply(message)

    def _look_at(self, focus: Message) -> None:
        symbol = focus["symbol"]
        self.focus = symbol
        self.books[symbol] = book(symbol, focus["book"])
        self.bars[symbol] = {bar["start_seconds"]: bar for bar in rows(BAR, focus["bars"])}
