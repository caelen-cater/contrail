# Home screens

What a display shows when nothing is being cast. There are three. `sky` is the default, except on a computer with 1 GB of memory or less, where `board` is: it needs about 200 MB less. Change it on the settings page, or with `contrail-receiver set home.screen board`.

## Sky

An aeroplane crosses the sky every few minutes, and its trail spreads out and fades. The colours follow the real sunrise and sunset, worked out from the time zone.

| Evening | Day | Night |
| --- | --- | --- |
| ![Sky in the evening](sky.webp) | ![Sky by day](sky-day.webp) | ![Sky at night](sky-night.webp) |

## Board

A split-flap board, as in old airports. It has the largest letters, and dims in the late evening.

![Board](board.webp)

## Chart

A flight chart, drawn from the name of the display, so every display has its own map. The route is drawn from the code, and changes with it.

| Day | Night |
| --- | --- |
| ![Chart by day](chart.webp) | ![Chart at night](chart-night.webp) |

## A cast begins

Half a second, for each of the three. The end of a cast goes the other way.

![Five moments of each screen as a cast begins](start-of-a-cast.webp)

## On every screen

| Someone new wants to cast | A page of your own, with the code in a corner |
| --- | --- |
| ![The prompt](approval.webp) | ![A dashboard with a small code in the corner](corner.webp) |

To see any of them in any state in a browser, without a receiver, run this from the root of the repository and open <http://localhost:8000/preview.html>:

```bash
python3 -m http.server -b 127.0.0.1 -d apps/receiver-linux/ui
```

The [README](../../apps/receiver-linux/ui/README.md) there says how to make another one.
