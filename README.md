# Chart S/R & Candlestick Patterns (Chrome extension)

Draws support / resistance lines and marks candlestick patterns on TradingView charts.

## Install (Chrome / Edge / Brave)
1. Open `chrome://extensions`, switch on **Developer mode**.
2. Click **Load unpacked** and choose this folder (unzipped).
3. Open any chart, e.g. https://in.tradingview.com/chart/?symbol=NSE:RELIANCE - lines and labels appear after ~1 second.

## What you see
- **Lines**: orange = resistance (above price), blue = support (below price). Label `R 1,472.5 x3` = level and number of swing touches.
- **Patterns**: green ▲ bullish, red ▼ bearish, yellow ◆ neutral, e.g. Hammer, Shooting Star, Doji,
  Bullish/Bearish Engulfing, Harami, Piercing Line, Dark Cloud Cover, Tweezer Top/Bottom,
  Morning/Evening Star, Three White Soldiers / Black Crows, Marubozu. Multi-candle patterns get a dashed box.
- Small panel (top-right of chart): toggle S/R, patterns, "@SR" (only patterns at a level), collapse.
  Click the extension icon for max lines, min touches, colours.

## How it works
TradingView draws charts on a canvas, so there is no data in the page to read. The extension reads the canvas pixels,
finds the green/red candles, rebuilds O/H/L/C for each, clusters swing highs/lows into levels and runs
pattern rules. Everything stays in your browser - nothing is sent anywhere.
Prices on the lines come from the chart's own O/H/L/C legend: hover any candle once (or leave the cursor off
the chart so the legend shows the last bar).

## Limits (honest list)
- Needs the default filled candles (not hollow / Heikin Ashi / bars) and the OHLC legend visible.
- Candle colours in the popup must match your chart's colours.
- Pattern detection needs candles at least 3px wide - zoom in if the panel says so. Accuracy is limited by pixel precision.
- Linear price scale assumed; on log scale the price labels are approximate.
- Works on the visible screen area only (it re-scans when you pan/zoom).
- Patterns are rule-based signals, not trading advice.

## Other sites
Add the site to `matches` in `manifest.json` (works wherever the chart is drawn on a normal 2D canvas).
