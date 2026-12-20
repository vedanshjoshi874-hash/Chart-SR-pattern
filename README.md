# Chart S/R & Pattern Finder (Chrome extension)

Click the toolbar icon on a TradingView chart to mark the key support / resistance levels and the patterns
found in the visible candles. Click again to switch it off (badge "ON" shows when active).

## Install (Chrome / Edge / Brave)
1. Open `chrome://extensions`, switch on **Developer mode**.
2. If you have the old version, remove it first (or click reload after replacing the folder).
3. **Load unpacked** -> choose this folder (unzipped).
4. Open a chart, e.g. https://in.tradingview.com/chart/?symbol=NSE:RELIANCE, click the extension icon.
   (Tip: pin the extension with the puzzle icon so it is always visible.)

Settings: right-click the icon -> Options, or the gear button on the small panel in the chart.

## What it draws
**Support / resistance** - only the important ones (default 4): swing points that were tested repeatedly,
or major highs/lows that were tested again. Orange = resistance, blue = support, label `R 1,472.5 x3`.

**Candlestick patterns** (labels on candles): Doji family, Hammer, Hanging Man, Inverted Hammer, Shooting Star,
Marubozu, Engulfing, Harami, Piercing Line, Dark Cloud Cover, Tweezer Top/Bottom, Morning/Evening Star,
Three White Soldiers, Three Black Crows.

**Chart patterns** (lines drawn on the chart, max 4 shown, best first):
- Head & Shoulders, Inverse Head & Shoulders (neckline, *forming* / *neckline broken*)
- Cup & Handle (cup curve, handle, breakout line)
- Double Top / Double Bottom, Triple Top / Triple Bottom (neckline)
- Ascending, Descending, Symmetrical Triangle
- Rising Wedge, Falling Wedge
- Rectangle (range)
- Bull Flag, Bear Flag (only flags forming now or just broken out)

Green = bullish, red = bearish, yellow = neutral (cup & handle is light blue).
Panel buttons: S/R, Pat (candles), Chart (chart patterns), @SR (candle patterns only at a level), gear, collapse.

## How it works
TradingView draws on a canvas, so the page holds no data to read. The extension reads the canvas pixels, rebuilds
O/H/L/C for each visible candle, finds swing highs/lows (zig-zag) and applies geometric rules. Everything runs in your
browser; nothing is sent anywhere. Prices on lines come from the chart's own O/H/L/C legend: hover a candle once.

## Honest limits
- Needs normal filled candles (not hollow / Heikin Ashi / bars), OHLC legend visible, candle colours matching Options.
- Looks only at what is on screen; zoom/scroll and it re-scans. Candles must be >= 3px wide for candle patterns.
- Chart patterns are rule-based and imperfect: on random price data roughly 1 in 3 charts of 150 candles still gets
  at least one label (that is why only the top 4 are shown). Treat labels as "look here", not as signals.
- Linear price scale assumed (labels approximate on log scale).
- Not trading advice.
