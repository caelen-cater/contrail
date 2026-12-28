sub init()
    m.colours = tokenColours()
    m.name = m.top.findNode("name")
    m.time = m.top.findNode("time")
    m.card = m.top.findNode("card")
    m.halfDays = CreateObject("roDeviceInfo").GetClockFormat() = "12h"
    ' What everything on the left and the right keeps from the edge, and where the last lines stand.
    m.edge = 76
    m.foot = 1004
    second = m.top.findNode("second")
    second.observeField("fire", "onSecond")
    second.control = "start"
    onSecond()
end sub

sub draw()
    drawTime()
    drawCard()
end sub

sub clear(group as object)
    group.removeChildrenIndex(group.getChildCount(), 0)
end sub

' ------------------------------------------------------------------ the name, at the top left

' Light on every sky, with a little shade behind it where the sky is bright.
sub drawName()
    clear(m.name)
    if m.top.name = "" then return
    shade = uiPicture(m.name, "pkg:/images/shade.png", 0, 0, 100, 160)
    label = uiText(m.name, "", "label", 26, m.colours.light, m.edge - 2, 94)
    uiName(label, m.top.name, "label", 26)
    uiPlace(label, m.edge - 2, 94)
    width = uiWidth(label)
    if width > 1000
        width = 1000
        label.width = width
    end if
    shade.width = width + 260
    shade.translation = [m.edge - 130, 5]
end sub

' ------------------------------------------------------------------ the time and the weather, low on the left

sub onSecond()
    time = CreateObject("roDateTime")
    time.ToLocalTime()
    minute = time.GetHours() * 60 + time.GetMinutes()
    if minute = m.top.minute then return
    m.top.minute = minute
    drawTime()
end sub

sub drawTime()
    clear(m.time)
    minute = m.top.minute
    if minute < 0 then return
    ink = m.colours.ink
    font = "clock"
    if not m.top.dark
        ink = m.colours.light
        ' Light type on a dark ground looks heavier than it is.
        font = "clock-light"
    end if

    hours = minute \ 60
    text = hours.ToStr()
    if m.halfDays
        hours = hours mod 12
        if hours = 0 then hours = 12
        text = hours.ToStr()
    else if hours < 10
        text = "0" + text
    end if
    text = text + ":" + Right("0" + (minute mod 60).ToStr(), 2)

    ' Each figure in the room of a nought, and a one in its own: 11:11 is set, not spaced out.
    x = m.edge - 2.6
    if Left(text, 1) = "1" then x = m.edge - 3.4
    for i = 1 to Len(text)
        letter = Mid(text, i, 1)
        room = 43.8
        rise = 0
        if letter = "1" then room = 28
        if letter = ":"
            room = 16.6
            rise = 6.8
        end if
        label = uiText(m.time, letter, font, 76, ink, x, m.foot - rise)
        ' Not with the Label's own width: a figure is a little wider than its room, and would be cut to nothing.
        uiPlace(label, x + (room - uiWidth(label)) / 2, m.foot - rise)
        x = x + room
    end for
    if m.halfDays
        half = "am"
        if minute >= 720 then half = "pm"
        label = uiText(m.time, half, "label", 26, ink, x + 11, m.foot)
        x = x + 11 + uiWidth(label)
    end if

    weather = m.top.weather
    if weather = invalid then return
    if weather.picture = invalid then return
    uiPicture(m.time, "pkg:/images/" + weather.picture + ".png", x + 26, m.foot - 41, 52, 52, ink)
    temp = Abs(weather.temp).ToStr() + Chr(176)
    if weather.temp < 0 then temp = Chr(8722) + temp
    uiText(m.time, temp, "figure", 41, ink, x + 86, m.foot)
end sub

' ------------------------------------------------------------------ the way in, low on the right

' What the card says: lines of parts, each [text, font]. An address is copied letter by letter, so it is set in
' the font for that.
function reading(offer as object) as object
    if offer.problem = "broken"
        return { sign: true, title: "This won" + Chr(8217) + "t work", lines: [[["This Roku gets", "words"]], [["the maths wrong.", "words"]]] }
    else if offer.problem = "unplugged"
        return { sign: true, title: "No network", lines: [[["Check this Roku" + Chr(8217) + "s", "words"]], [["connection.", "words"]]] }
    else if offer.problem = "offline"
        return { sign: true, title: "No connection", lines: [[[offer.site, "words"]], [["can" + Chr(8217) + "t be reached.", "words"]]] }
    else if offer.problem = "connecting"
        return { sign: true, title: "Connecting", lines: [[["The code will be", "words"]], [["here in a moment.", "words"]]] }
    else if offer.problem = "locked"
        return { title: "Too many tries", lines: [[["Scan instead, or", "words"]], [["type again later.", "words"]]] }
    else if offer.site = invalid
        return { lines: [[["Scan with the", "words"]], [["Contrail app", "strong"]], [["on this network", "words"]]] }
    else if offer.code = invalid
        return { lines: [[["Scan to share", "words"]], [["something here", "words"]]] }
    else if Instr(1, offer.site, ":") = 0
        return { code: offer.code, lines: [[["Go to ", "words"], [offer.site, "strong"]], [["and enter", "words"]]] }
    end if
    parts = offer.site.Split("://")
    return { code: offer.code, lines: [[["Go to", "words"]], [[parts[0] + "://", "address"]], [[parts[1], "address"]], [["and enter", "words"]]] }
end function

sub drawCard()
    clear(m.card)
    offer = m.top.offer
    if offer = invalid then return
    says = reading(offer)
    qr = offer.qr
    if says.sign = true then qr = invalid

    ink = m.colours.ink
    soft = uiAlpha(ink, 0.76)
    paper = "0xffffffff"
    ground = paper
    if not m.top.dark
        ink = m.colours.light
        soft = uiAlpha(ink, 0.76)
        paper = "0xc6cfddff"
        ground = m.colours.nightGround
    end if

    ' Everything is counted in modules of the QR code: its quiet zone is the margin of the card.
    dots = 6
    modules = 37
    if qr <> invalid
        dots = qr.dots
        modules = qr.modules
    end if
    pad = dots * 4
    width = dots * (modules + 8)
    x = 1920 - m.edge - width

    ' From the foot up: the code, then the words, then the QR code.
    lines = says.lines
    baseline = m.foot - pad
    above = baseline
    if says.code <> invalid then above = baseline - 60
    first = above - 34 * (lines.Count() - 1)
    top = first - 27
    if says.title <> invalid then top = top - 34
    bar = top - pad + 9
    if says.sign = true then bar = top - 39 - 18 - pad
    high = bar
    if qr <> invalid then high = bar - width

    shadow = m.colours.dayShadow
    if not m.top.dark then shadow = m.colours.nightShadow
    uiPicture(m.card, "pkg:/images/shadow.9.png", x - 60, high - 47, width + 120, m.foot - high + 120, shadow)
    if qr <> invalid
        uiPicture(m.card, "pkg:/images/sheet-top.9.png", x, high, width, width, paper)
        uiPicture(m.card, "pkg:/images/sheet-foot.9.png", x, bar, width, m.foot - bar, ground)
        if m.top.dark
            line = uiNode(m.card, "Rectangle")
            line.color = uiAlpha(ink, 0.17)
            line.width = width - 2 * pad
            line.height = 1
            line.translation = [x + pad, bar]
        end if
        uiPicture(m.card, qr.uri, x + pad, high + pad, modules * dots, modules * dots, m.colours.ink)
    else
        uiPicture(m.card, "pkg:/images/sheet.9.png", x, high, width, m.foot - high, ground)
    end if

    if says.sign = true
        sign = uiPicture(m.card, "pkg:/images/mark.png", x + pad, high + pad, 39, 39, ink)
        if offer.problem = "offline" or offer.problem = "unplugged" then sign.opacity = 0.38
    end if
    if says.title <> invalid then uiText(m.card, says.title, "strong", 26, ink, x + pad, first - 34)
    for i = 0 to lines.Count() - 1
        at = x + pad
        for each part in lines[i]
            colour = ink
            if part[1] = "words" then colour = soft
            size = 26
            if part[1] = "address" then size = 20
            label = uiText(m.card, part[0], part[1], size, colour, at, first + 34 * i)
            at = at + uiWidth(label)
        end for
    end for
    if says.code <> invalid then drawCode(says.code, x + pad, baseline, width - 2 * pad, ink)
end sub

' The code in two groups, with a short trail and a dot between them, in the widest letters that fit.
sub drawCode(code as object, x as float, baseline as float, width as float, ink as string)
    first = uiText(m.card, code[0], "code-112", 50, ink, x, baseline)
    second = uiText(m.card, code[1], "code-112", 50, ink, x, baseline)
    for cut = 112 to 76 step -4
        first.font = uiFont("code-" + cut.ToStr(), 50)
        second.font = uiFont("code-" + cut.ToStr(), 50)
        if uiWidth(first) + uiWidth(second) + 42 <= width then exit for
    end for
    wide = uiWidth(first) + uiWidth(second) + 42
    if wide > width
        size = Int(50 * width / wide)
        first.font = uiFont("code-76", size)
        second.font = uiFont("code-76", size)
        uiPlace(first, x, baseline)
    end if
    ' Letter spacing ends the second group too, and is not part of what one sees of it.
    uiPlace(second, x + width + 1.5 - uiWidth(second), baseline)
    from = x + uiWidth(first) - 1.5
    room = second.translation[0] - from
    dash = from + (room - 30) / 2
    middle = baseline - 18.2
    uiPicture(m.card, "pkg:/images/dash.png", dash, middle - 3, 23, 6, ink)
    uiPicture(m.card, "pkg:/images/dot.png", dash + 18.4, middle - 6, 12, 12, m.colours.signal)
end sub
