sub init()
    m.colours = tokenColours()
    m.card = m.top.findNode("card")
    m.fade = m.top.findNode("fade")
    m.stay = m.top.findNode("while")
    m.stay.observeField("fire", "goOut")
    m.here = false
end sub

sub come()
    if m.top.offer = invalid then return
    m.stay.control = "stop"
    m.stay.control = "start"
    if m.here then return
    m.here = true
    draw()
    fade(1)
end sub

sub goOut()
    m.here = false
    fade(0)
end sub

sub leave()
    m.here = false
    m.stay.control = "stop"
    m.fade.control = "stop"
    m.card.opacity = 0
end sub

sub fade(goal as float)
    m.fade.control = "stop"
    m.top.findNode("to").keyValue = [m.card.opacity, goal]
    m.fade.control = "start"
end sub

' At the top right: the foot belongs to subtitles and to the bar of the player, and the clock that the player shows up
' here is covered as a whole.
sub draw()
    if not m.here then return
    m.card.removeChildrenIndex(m.card.getChildCount(), 0)
    offer = m.top.offer
    qr = offer.qr
    ink = m.colours.light
    soft = uiAlpha(ink, 0.72)
    trouble = offer.problem <> invalid and offer.problem <> "locked"
    if trouble then qr = invalid

    ' The words come first, because the card is as wide as they are.
    pad = 17
    high = 206
    plate = 0
    x = 37
    if qr <> invalid
        ' Two modules of margin, as in the corner of the receiver for Linux.
        plate = qr.dots * (qr.modules + 4)
        high = plate + 2 * pad
        x = pad + plate + 28
    end if
    middle = high / 2
    ' Two lines stand a little lower than a code and what is under it, to be in the middle too.
    if trouble or offer.code = invalid or offer.site = invalid then middle = middle + 7
    words = uiNode(m.card, "Group")
    uiText(words, "SHARE HERE", "kicker", 21, soft, x, middle - 56)
    if trouble
        title = "No connection"
        if offer.problem = "connecting" then title = "Connecting"
        uiText(words, title, "strong", 35, ink, x, middle + 6)
        line = uiText(words, "", "text", 28, soft, x, middle + 57)
        if offer.site <> invalid then line.text = offer.site + " can" + Chr(8217) + "t be reached."
        if offer.problem = "connecting" then line.text = "The code will be here in a moment."
    else if offer.code <> invalid and offer.site <> invalid
        dash = x + uiWidth(uiText(words, offer.code[0], "code-112", 52, ink, x, middle + 13)) + 4
        uiPicture(words, "pkg:/images/dash.png", dash, middle - 8.9, 24, 5.5, ink)
        uiPicture(words, "pkg:/images/dot.png", dash + 19, middle - 12.2, 12, 12, m.colours.signal)
        uiText(words, offer.code[1], "code-112", 52, ink, dash + 40, middle + 13)
        site = uiText(words, offer.site, "strong", 35, ink, x, middle + 67)
        for size = 34 to 20 step -1
            if uiWidth(site) <= 460 then exit for
            site.font = uiFont("strong", size)
            uiPlace(site, x, middle + 67)
        end for
    else
        first = "Scan with"
        second = "your camera"
        if offer.site = invalid
            first = "Scan with the"
            second = "Contrail app"
        end if
        uiText(words, first, "strong", 35, ink, x, middle + 6)
        uiText(words, second, "strong", 35, ink, x, middle + 53)
    end if

    width = words.boundingRect().x + words.boundingRect().width + 37
    left = 1920 - 76 - width
    top = 54
    m.card.translation = [left, top]
    back = [
        uiPicture(m.card, "pkg:/images/shadow.9.png", -60, -47, width + 120, high + 120, m.colours.paneShadow)
        uiPicture(m.card, "pkg:/images/sheet.9.png", 0, 0, width, high, m.colours.pane)
    ]
    if qr <> invalid
        back.push(uiPicture(m.card, "pkg:/images/plate.9.png", pad, pad, plate, plate, m.colours.plate))
        back.push(uiPicture(m.card, qr.uri, pad + 2 * qr.dots, pad + 2 * qr.dots, qr.modules * qr.dots, qr.modules * qr.dots, m.colours.ink))
    end if
    for i = 0 to back.Count() - 1
        m.card.insertChild(back[i], i)
    end for
end sub
