# Home screens

What a display shows when nothing is being cast. There are three. `sky` is the default, except on a computer with 512 MB of memory, where `board` is. Change it on the settings page, or with `contrail-receiver set home.screen board`.

What a screen shows besides the code can be changed in the same two places. `home.show_name off` takes the display's name away on all three. The sky has more: `home.show_clock` and `home.show_date` (`on` or `off`), `home.weather` (`off`, `simple` for the temperature with a small picture of the sky, `detailed` for the sky in words, today’s high and low and the place as well), `home.card` (`tall` for the code under the QR code, `wide` for the code beside it) and `home.view` (`ground` for the sky from a hill over a bay, `above` for the sky from over the clouds, `turns` for each in turn).

## Sky

A living sky over a bay, with a town at the water. Aircraft cross it every few minutes, and their trails spread out and fade. The sun, the moon and the stars stand where they are over the place you named, or by the time zone if you named none, and the clouds are those of the weather there.

| Evening | Day | Night |
| --- | --- | --- |
| ![Sky in the evening](sky.webp) | ![Sky by day](sky-day.webp) | ![Sky at night](sky-night.webp) |

Every half hour the display goes above the clouds and back, unless you choose one of the two.

| Above the clouds | At sunset | At night |
| --- | --- | --- |
| ![Above the clouds by day](sky-above.webp) | ![Above the clouds at sunset](sky-above-evening.webp) | ![Above the clouds at night](sky-above-night.webp) |

These have the wide card, the date and more of the weather:

| Rain | Snow | A thunderstorm |
| --- | --- | --- |
| ![Rain in the afternoon](sky-rain.webp) | ![A morning with snow](sky-snow.webp) | ![A thundercloud over the bay](sky-storm.webp) |

And on a display that stands upright:

<img src="sky-upright.webp" alt="The sky on an upright display" width="270">

A computer whose graphics card cannot keep up shows finished pictures of the same sky instead, and changes them as the light does.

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
