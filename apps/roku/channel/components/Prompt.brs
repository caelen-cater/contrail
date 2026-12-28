sub init()
    m.colours = tokenColours()
    m.card = m.top.findNode("card")
    m.second = m.top.findNode("second")
    m.second.observeField("fire", "onSecond")
    m.since = CreateObject("roTimespan")
    m.quiet = CreateObject("roTimespan")
    m.calm = false
    m.top.visible = false
end sub

sub ask()
    question = m.top.question
    if question = invalid
        m.second.control = "stop"
        m.top.visible = false
        return
    end if
    m.card.removeChildrenIndex(m.card.getChildCount(), 0)
    m.since.Mark()
    m.quiet.Mark()
    m.calm = false
    m.chosen = 0

    ' As wide as the name wants it, between these two.
    ink = m.colours.light
    title = uiText(m.card, "", "name", 73, ink, 0, 720)
    uiName(title, question.name, "name", 73)
    width = uiWidth(title) + 121
    if width < 1123 then width = 1123
    if width > 1382 then width = 1382
    x = (1920 - width) / 2
    title.width = width - 121

    shadow = uiPicture(m.card, "pkg:/images/shadow.9.png", x - 60, 560 - 40, width + 120, 455 + 100, m.colours.paneShadow)
    pane = uiPicture(m.card, "pkg:/images/pane.9.png", x, 560, width, 455, m.colours.pane)
    m.card.insertChild(shadow, 0)
    m.card.insertChild(pane, 1)

    x = x + 60
    kicker = "SOMEONE NEW"
    if question.waiting > 0 then kicker = kicker + ", AND " + question.waiting.ToStr() + " MORE WAITING"
    uiText(m.card, kicker, "kicker", 25, uiAlpha(ink, 0.72), x, 632)
    uiPlace(title, x, 721)
    uiText(m.card, "wants to share here", "text", 50, uiAlpha(ink, 0.88), x, 789)

    m.buttons = []
    at = x
    for each words in ["Allow", "Just this once", "Don" + Chr(8217) + "t allow"]
        label = uiText(m.card, words, "button", 46, ink, at + 41, 900)
        room = uiWidth(label) + 82
        ring = uiPicture(m.card, "pkg:/images/ring.9.png", at - 11, 839 - 11, room + 22, 111, ink)
        back = uiPicture(m.card, "pkg:/images/pill.9.png", at, 839, room, 89)
        m.card.removeChild(label)
        m.card.appendChild(label)
        m.buttons.push({ label: label, ring: ring, back: back })
        at = at + room + 22
    end for
    choose(0)

    ' How long there is to answer: a trail that gets shorter, with a dot at its head.
    m.long = width - 120
    m.from = x
    line = uiNode(m.card, "Rectangle")
    line.color = uiAlpha(ink, 0.14)
    line.width = m.long
    line.height = 2
    line.translation = [x, 973]
    m.trail = uiPicture(m.card, "pkg:/images/fade.png", x, 972, m.long, 4, uiAlpha(ink, 0.78))
    m.head = uiPicture(m.card, "pkg:/images/dot.png", x, 967, 14, 14, m.colours.signal)
    m.total = question.seconds
    countDown()
    m.second.control = "start"

    m.top.visible = true
    m.top.findNode("come").control = "start"
    m.top.setFocus(true)
end sub

sub countDown()
    left = 1 - m.since.TotalMilliseconds() / 1000 / m.total
    if left < 0 then left = 0
    m.trail.width = m.long * left + 1
    m.head.translation = [m.from + (m.long - 14) * left, 967]
end sub

' A Roku gives the keys back to whoever had them before a keyboard, and does not say when.
sub onSecond()
    countDown()
    if not m.top.isInFocusChain() then m.top.setFocus(true)
end sub

sub choose(at as integer)
    m.chosen = at
    for i = 0 to 2
        button = m.buttons[i]
        button.ring.visible = i = at
        button.back.blendColor = "0xffffff1a"
        if i = at then button.back.blendColor = "0xffffff33"
    end for
    m.buttons[0].back.blendColor = m.colours.signal
    m.buttons[0].label.color = m.colours.textOnSignal
end sub

function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return true
    ' A key that was on its way to something else must not let anyone in, and neither must the ones after it from
    ' someone who has not looked up yet.
    if not m.calm
        m.calm = m.quiet.TotalMilliseconds() >= m.top.calm
        m.quiet.Mark()
        if not m.calm then return true
    end if
    if key = "right" or key = "down"
        choose((m.chosen + 1) mod 3)
    else if key = "left" or key = "up"
        choose((m.chosen + 2) mod 3)
    else if key = "OK"
        m.top.answer = { id: m.top.question.id, answer: ["always", "once", "no"][m.chosen] }
    else if key = "back"
        m.top.answer = { id: m.top.question.id, answer: "no" }
    end if
    return true
end function
