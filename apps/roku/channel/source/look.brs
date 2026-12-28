' Made by tools/pictures.mjs from design/tokens.json, the look of the receiver for Linux and the pictures.
' Do not edit.

function tokenColours() as object
    return {
        ink: "0x0c1826ff",
        inkRaised: "0x15273bff",
        inkLine: "0x2a4058ff",
        haze: "0xeaf1f5ff",
        hazeRaised: "0xffffffff",
        hazeLine: "0xc3d2dcff",
        textOnInk: "0xf2f7faff",
        textOnInkSoft: "0xa9bccbff",
        textOnHaze: "0x0c1826ff",
        textOnHazeSoft: "0x4b6274ff",
        signal: "0x14b8a6ff",
        signalStrong: "0x0f766eff",
        textOnSignal: "0x03201dff",
        sky: "0x4aa3dfff",
        skyDeep: "0x12507fff",
        good: "0x1f9d6bff",
        warn: "0xe2a100ff",
        bad: "0xd6332aff",
        black: "0x000000ff",
        white: "0xffffffff",
        light: "0xf4f8fbff",
        nightGround: "0x121b2de6",
        pane: "0x0e1622ff",
        plate: "0xe2eaf1ff",
        paneShadow: "0x02060c6b",
        dayShadow: "0x08122229",
        nightShadow: "0x02060c4d"
    }
end function

' The skies by the minute of a day on which the sun is up from 6:06 to 18:54. dark: the words at the foot need
' dark ink. trail: the light on an aircraft and its trail. Under a grey sky none is seen.
function skyPictures() as object
    return {
        fair: [
            { file: "fair-0000", minute: 0, dark: false, trail: "0x6b7aa8ff" },
            { file: "fair-0436", minute: 276, dark: false, trail: "0x7583adff" },
            { file: "fair-0530", minute: 330, dark: false, trail: "0xc46a86ff" },
            { file: "fair-0615", minute: 375, dark: true, trail: "0xffe4c6ff" },
            { file: "fair-0712", minute: 432, dark: true, trail: "0xffffffff" },
            { file: "fair-0900", minute: 540, dark: true, trail: "0xffffffff" },
            { file: "fair-1130", minute: 690, dark: true, trail: "0xffffffff" },
            { file: "fair-1400", minute: 840, dark: true, trail: "0xffffffff" },
            { file: "fair-1630", minute: 990, dark: true, trail: "0xffffffff" },
            { file: "fair-1742", minute: 1062, dark: true, trail: "0xfffaf0ff" },
            { file: "fair-1830", minute: 1110, dark: true, trail: "0xfff0cfff" },
            { file: "fair-1906", minute: 1146, dark: false, trail: "0xff9d78ff" },
            { file: "fair-1945", minute: 1185, dark: false, trail: "0x8a6a92ff" },
            { file: "fair-2048", minute: 1248, dark: false, trail: "0x4d5c8cff" },
            { file: "fair-2230", minute: 1350, dark: false, trail: "0x5a699aff" }
        ],
        grey: [
            { file: "grey-0600", minute: 360, dark: false },
            { file: "grey-1200", minute: 720, dark: true },
            { file: "grey-1845", minute: 1125, dark: true },
            { file: "grey-2300", minute: 1380, dark: false }
        ]
    }
end function

' The drawing for a WMO weather code: [by day, by night].
function weatherPictures() as object
    return {
        "0": ["weather-1", "weather-2"],
        "1": ["weather-3", "weather-4"],
        "2": ["weather-5", "weather-6"],
        "3": ["weather-7", "weather-7"],
        "45": ["weather-8", "weather-8"],
        "48": ["weather-8", "weather-8"],
        "51": ["weather-9", "weather-9"],
        "53": ["weather-9", "weather-9"],
        "55": ["weather-9", "weather-9"],
        "56": ["weather-10", "weather-10"],
        "57": ["weather-10", "weather-10"],
        "61": ["weather-11", "weather-11"],
        "63": ["weather-11", "weather-11"],
        "65": ["weather-12", "weather-12"],
        "66": ["weather-10", "weather-10"],
        "67": ["weather-10", "weather-10"],
        "71": ["weather-13", "weather-13"],
        "73": ["weather-13", "weather-13"],
        "75": ["weather-13", "weather-13"],
        "77": ["weather-13", "weather-13"],
        "80": ["weather-14", "weather-15"],
        "81": ["weather-14", "weather-15"],
        "82": ["weather-14", "weather-15"],
        "85": ["weather-16", "weather-17"],
        "86": ["weather-16", "weather-17"],
        "95": ["weather-18", "weather-18"],
        "96": ["weather-19", "weather-19"],
        "99": ["weather-19", "weather-19"]
    }
end function
