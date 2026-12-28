sub init()
    m.now = m.top.findNode("now")
    m.next = m.top.findNode("next")
    m.turn = m.top.findNode("turn")
    m.flight = m.top.findNode("flight")
    m.fly = m.top.findNode("fly")
    m.spread = m.top.findNode("spread")
    m.pause = m.top.findNode("pause")
    m.half = m.top.findNode("half")
    m.half.observeField("fire", "onHalf")
    m.before = -1
    m.skies = skyPictures()
    m.shown = ""
    m.next.observeField("loadStatus", "onNextLoaded")
    m.turn.observeField("state", "onTurned")
    m.fly.observeField("state", "onFlown")
    m.spread.observeField("state", "onSpread")
    m.pause.observeField("fire", "depart")
end sub

' Shows the picture whose time is nearest. The first one is there at once. The next hour comes in slowly enough
' that nobody looks up, and what someone has just asked for, such as another town, in a few seconds.
sub show()
    jump = Abs(m.top.minute - m.before)
    m.leap = m.before >= 0 and jump > 5 and jump < 1435
    m.before = m.top.minute
    if m.top.grey then list = m.skies.grey else list = m.skies.fair
    best = list[0]
    least = 1440
    for each sky in list
        apart = Abs(sky.minute - m.top.minute)
        if apart > 720 then apart = 1440 - apart
        if apart < least
            best = sky
            least = apart
        end if
    end for
    if best.file = m.shown then return
    m.shown = best.file
    m.sky = best
    uri = "pkg:/images/sky/" + best.file + ".jpg"
    if m.now.uri = ""
        m.now.uri = uri
        m.top.dark = best.dark
    else
        m.turn.control = "stop"
        m.half.control = "stop"
        m.next.opacity = 0
        if m.leap or m.wasGrey <> m.top.grey then m.turn.duration = 4 else m.turn.duration = 45
        m.next.uri = uri
    end if
    m.wasGrey = m.top.grey
end sub

sub onNextLoaded()
    if m.next.loadStatus <> "ready" or m.next.uri = "" then return
    if m.top.active
        m.turn.control = "start"
        m.half.duration = m.turn.duration / 2
        m.half.control = "start"
    else
        settle()
    end if
end sub

' Half way, the words change their ink with it.
sub onHalf()
    m.top.dark = m.sky.dark
end sub

sub onTurned()
    if m.turn.state = "stopped" and m.next.opacity > 0.99 then settle()
end sub

' The new picture is the picture. The one behind it is loaded at once, so that nothing shows through.
sub settle()
    m.now.uri = m.next.uri
    m.next.opacity = 0
    m.top.dark = m.sky.dark
end sub

sub onActive()
    if m.top.active
        m.pause.control = "start"
    else
        m.pause.control = "stop"
        m.fly.control = "stop"
        m.spread.control = "stop"
        m.flight.opacity = 0
    end if
end sub

' An aircraft crosses the upper half of the picture, from one side or the other.
sub depart()
    if not m.top.active then return
    if m.sky.trail = invalid
        m.pause.control = "start"
        return
    end if
    from = 120 + Rnd(300)
    till = 60 + Rnd(300)
    ' Not quite level is what a way across the sky looks like.
    if Abs(from - till) < 110 then till = from + 170
    angle = Atn((from - till) / 2000)
    if Rnd(2) = 1
        m.flight.translation = [-40, from]
        m.flight.rotation = angle
    else
        m.flight.translation = [1960, from]
        m.flight.rotation = 3.14159265 - angle
    end if
    m.top.findNode("trail").blendColor = m.sky.trail
    m.top.findNode("craft").blendColor = m.sky.trail
    m.top.findNode("craft").visible = true
    m.flight.opacity = 1
    m.fly.control = "start"
end sub

sub onFlown()
    if m.fly.state <> "stopped" or not m.top.active then return
    m.top.findNode("craft").visible = false
    m.spread.control = "start"
end sub

sub onSpread()
    if m.spread.state = "stopped" and m.top.active then m.pause.control = "start"
end sub
