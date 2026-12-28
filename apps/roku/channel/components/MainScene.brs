' Puts the parts together. What people see is one of three things: the home screen, black, or the cast. Every way
' between two of them goes through black, because that is where a video can be put in place or taken away.

sub init()
    for each id in ["stage", "sky", "drift", "face", "hint", "black", "sign", "signName", "signMore", "corner", "settings", "prompt", "receiver", "weather"]
        m[id] = m.top.findNode(id)
    end for
    m.colours = tokenColours()
    m.top.backgroundColor = m.colours.black
    m.top.backgroundUri = ""
    m.values = settingsRead()
    wearColours()

    ink = m.colours.light
    m.hint.font = uiFont("label", 26)
    m.hint.color = ink
    uiPlace(m.hint, 74, 134)
    m.signName.font = uiFont("name", 60)
    m.signName.color = ink
    m.signMore.font = uiFont("text", 34)
    m.signMore.color = uiAlpha(ink, 0.72)
    m.top.findNode("signTrail").blendColor = uiAlpha(ink, 0.72)
    m.top.findNode("signDot").blendColor = m.colours.signal

    ' "start", "home", "black" or "cast".
    m.shown = "start"
    m.moving = false
    m.orders = []
    m.early = []
    ' Who wants to be let in, while the keyboard is still in front of the question.
    m.atTheDoor = invalid
    m.owner = ""
    m.failed = false
    m.launched = false

    m.receiver.observeField("news", "onNews")
    m.weather.observeField("weather", "onWeather")
    m.weather.observeField("towns", "onTowns")
    m.stage.observeField("report", "onReport")
    m.stage.observeField("data", "onData")
    m.stage.observeField("ready", "onReady")
    m.prompt.observeField("answer", "onAnswer")
    m.settings.observeField("wish", "onWish")
    m.settings.observeField("open", "onSettings")
    m.settings.observeField("typing", "onTyping")
    m.face.observeField("minute", "onMinute")
    m.sky.observeField("dark", "onInk")
    for each id in ["depart", "arrive", "cover", "uncover"]
        m.top.findNode(id).observeField("state", "onMoved")
    end for
    m.top.findNode("minute").observeField("fire", "onDrift")
    m.top.findNode("minute").control = "start"

    m.face.name = m.values.name
    m.settings.values = m.values
    m.settings.devices = []
    onMinute()
    onInk()
    m.weather.control = "run"
    askForWeather()
    m.receiver.control = "run"
    move("arrive")
    m.top.setFocus(true)
end sub

' Roku measures how long a channel takes until its home screen is all there. The way in is a part of that.
sub onHome()
    if m.launched or m.shown = "start" or m.face.offer = invalid then return
    if m.face.offer.problem = "connecting" then return
    m.launched = true
    m.top.signalBeacon("AppLaunchComplete")
end sub

' The Roku draws its keyboard in these.
sub wearColours()
    light = m.colours.light
    palette = CreateObject("roSGNode", "RSGPalette")
    palette.colors = {
        DialogBackgroundColor: m.colours.pane, DialogTitleColor: light, DialogTextColor: uiAlpha(light, 0.72), DialogSecondaryTextColor: uiAlpha(light, 0.72),
        DialogItemColor: light, DialogSecondaryItemColor: uiAlpha(light, 0.12), DialogInputFieldColor: uiAlpha(light, 0.12), DialogKeyboardColor: uiAlpha(light, 0.08),
        DialogFocusColor: m.colours.signal, DialogFocusItemColor: m.colours.textOnSignal, DialogFootprintColor: uiAlpha(light, 0.12)
    }
    m.top.palette = palette
end sub

' The receiver hears nothing before it has said something: until then its thread may not be listening.
sub command(order as object)
    if m.early <> invalid then m.early.push(order) else m.receiver.command = order
end sub

' ------------------------------------------------------------------ what the receiver says

sub onNews(event as object)
    if m.early <> invalid
        early = m.early
        m.early = invalid
        for each order in early
            command(order)
        end for
    end if
    for each item in event.getData()
        what = item.what
        if what = "offer"
            m.face.offer = item
            m.corner.offer = item
            onHome()
        else if what = "prompt"
            m.atTheDoor = item
            if m.settings.typing then m.settings.putAway = true else openTheDoor(700)
        else if what = "promptClosed"
            m.atTheDoor = invalid
            m.prompt.question = invalid
            focus()
        else if what = "player"
            m.orders.push(item)
            proceed()
        else if what = "status"
            onStatus(item.status)
        else if what = "devices"
            m.settings.devices = item.devices
        else if what = "check"
            m.settings.times = item.times
            time = item.times.Peek()
            print "check: "; time.name; ", "; time.ms; " ms, "; time.right
            if not time.right then print "check: gave "; time.gave; " instead of "; time.wanted
        else if what = "broken"
            m.face.offer = { problem: "broken" }
            onHome()
        end if
    end for
end sub

' Asks whether to let someone in. Nothing may be in front of the question: whoever cannot see it would answer it
' with the next key.
sub openTheDoor(calm as integer)
    m.corner.away = true
    m.prompt.calm = calm
    m.prompt.question = m.atTheDoor
    m.atTheDoor = invalid
end sub

sub onTyping()
    if m.settings.typing then return
    ' Whoever was typing has pressed OK for every letter, and may take a moment to see what is there now.
    if m.atTheDoor <> invalid then openTheDoor(1500) else focus()
end sub

' Does the orders one after the other. The ones that need a way through black wait for it. What the player does
' with an order can lead back in here, and then there is nothing to do: the loop is still running.
sub proceed()
    if m.proceeding = true then return
    m.proceeding = true
    doOrders()
    m.proceeding = false
end sub

sub doOrders()
    while m.orders.Count() > 0 and not m.moving
        order = m.orders[0]
        if order.order = "open"
            m.orders.Shift()
            m.owner = order.owner
            sign(m.owner, "")
            if m.shown = "home"
                move("depart")
                return
            end if
        else if order.order = "close"
            if m.shown = "cast"
                move("cover")
                return
            end if
            m.orders.Shift()
            m.stage.callFunc("obey", order)
            m.corner.away = true
            if m.orders.Count() = 0
                unsign()
                move("arrive")
                return
            end if
        else
            m.orders.Shift()
            ' The last one failed, and this is the next one from the same person.
            if order.order = "load" and m.failed then sign(m.owner, "")
            m.stage.callFunc("obey", order)
            if m.shown = "cast" then focus()
        end if
    end while
    if not m.moving and m.shown = "black" and m.stage.ready then move("uncover")
end sub

sub move(way as string)
    m.moving = true
    if way = "arrive"
        m.sky.visible = true
        m.drift.visible = true
        m.sky.active = true
    else if way = "depart"
        m.settings.putAway = true
    else if way = "uncover"
        m.top.findNode("tell").control = "stop"
        m.top.findNode("signAway").keyValue = [m.sign.opacity, 0]
    end if
    m.way = way
    m.top.findNode(way).control = "start"
end sub

sub onMoved()
    if not m.moving then return
    if m.top.findNode(m.way).state <> "stopped" then return
    m.moving = false
    if m.way = "arrive"
        m.shown = "home"
        onHome()
    else if m.way = "uncover"
        m.shown = "cast"
        unsign()
    else
        m.shown = "black"
        m.sky.active = false
        m.sky.visible = false
        m.drift.visible = false
        if m.settings.open then m.settings.open = false
        m.settings.opacity = 1
    end if
    focus()
    proceed()
end sub

' It may still be coming when what it announces is there: a picture loads faster than a name appears.
sub unsign()
    m.top.findNode("tell").control = "stop"
    m.sign.opacity = 0
    m.failed = false
end sub

' Who is about to share, or what went wrong, on black.
sub sign(name as string, more as string)
    unsign()
    uiName(m.signName, name, "name", 60)
    m.signMore.text = more
    m.top.findNode("tell").control = "start"
end sub

sub onStatus(status as object)
    if status.state <> "error" or status.error = invalid then return
    words = {
        load_failed: ["This could not be opened", "The address may be wrong, or only work where you are signed in."],
        format: ["This Roku cannot play that", "MP4 videos, MP3 music and JPEG or PNG pictures nearly always work."],
        drm: ["This video is protected", "Its makers do not let it leave their own apps. Try their app on this Roku."]
    }
    says = words[status.error.code]
    if says = invalid then says = ["Something went wrong", "Share it again."]
    if m.shown = "cast"
        m.black.opacity = 1
        m.shown = "black"
    end if
    m.stage.ready = false
    sign(says[0], says[1])
    m.failed = true
end sub

' ------------------------------------------------------------------ what the player says

sub onReport(event as object)
    command({ do: "player", report: event.getData() })
end sub

sub onData()
    ' Once a second is enough to say that it is not stuck.
    if m.dataSaid = invalid then m.dataSaid = CreateObject("roTimespan")
    if m.dataSaid.TotalMilliseconds() < 1000 then return
    m.dataSaid.Mark()
    command({ do: "data" })
end sub

sub onReady()
    proceed()
end sub

' ------------------------------------------------------------------ the remote

sub focus()
    if m.prompt.visible
        m.prompt.setFocus(true)
    else if m.settings.open
        m.settings.setFocus(true)
    else if m.shown = "cast" and m.stage.takesKeys
        m.stage.findNode("video").setFocus(true)
    else
        m.top.setFocus(true)
    end if
end sub

sub onAnswer(event as object)
    said = event.getData()
    command({ do: "answer", id: said.id, answer: said.answer })
end sub

function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return false
    if m.shown = "cast" or m.shown = "black" or (m.moving and m.way = "depart")
        if key = "back"
            command({ do: "end" })
            return true
        end if
        ' What the player has no use for shows the way in, for the next person. The key with the star is Roku's.
        if key <> "options" then m.corner.asked = true
        return false
    end if
    ' Back from here leaves the channel, as on every Roku.
    if key = "back" then return false
    if key = "OK" or key = "options"
        m.settings.open = true
    else
        m.top.findNode("hintShow").control = "start"
    end if
    return true
end function

sub onSettings()
    if m.settings.open then m.hint.opacity = 0
    focus()
end sub

sub onWish(event as object)
    wish = event.getData()
    if wish.do = "name" or wish.do = "approval" or wish.do = "relay" or wish.do = "place"
        m.values[wish.do] = wish.value
        if wish.do = "place" then settingsWrite("place", placeText(wish.value)) else settingsWrite(wish.do, wish.value)
        m.settings.values = m.values
    end if
    if wish.do = "name" then m.face.name = wish.value
    if wish.do = "place"
        askForWeather()
    else if wish.do = "towns"
        m.weather.wish = { do: "towns", text: wish.value }
    else if wish.do = "forget"
        command({ do: "forget", id: wish.value })
    else
        command({ do: wish.do, value: wish.value })
    end if
end sub

sub onCheck()
    if not m.top.check then return
    if m.shown = "start" or m.shown = "home"
        m.settings.open = true
        m.settings.callFunc("go", "check")
    end if
    m.settings.times = []
    command({ do: "check" })
end sub

' ------------------------------------------------------------------ the sky and the weather

sub askForWeather()
    m.weather.wish = { do: "weather", place: m.values.place }
end sub

sub onTowns()
    m.settings.towns = m.weather.towns
end sub

sub onWeather()
    weather = m.weather.weather
    if weather = invalid
        m.face.weather = invalid
        m.sky.grey = false
    else
        drawings = weatherPictures()[weather.code.ToStr()]
        picture = invalid
        if drawings <> invalid
            if weather.day then picture = drawings[0] else picture = drawings[1]
        end if
        m.face.weather = { temp: weather.temp, picture: picture }
        m.sky.grey = weather.code = 3 or weather.code >= 45
    end if
    onMinute()
end sub

' Where the sun is up from 6:06 to 18:54, as in the pictures of the sky, while it is up from sunrise to sunset here.
' Without a place there is no sunrise, and the clock has to do.
sub onMinute()
    minute = m.face.minute
    if minute < 0 then return
    weather = m.weather.weather
    if weather <> invalid
        rise = weather.sunrise
        sets = weather.sunset
        if rise >= 0 and sets > rise
            if minute >= rise and minute <= sets
                minute = 366 + (minute - rise) * 768 / (sets - rise)
            else
                since = minute - sets
                if since < 0 then since = since + 1440
                minute = (1134 + since * 672 / (1440 - sets + rise)) mod 1440
            end if
        end if
    end if
    m.sky.minute = minute
end sub

sub onInk()
    m.face.dark = m.sky.dark
end sub

sub onDrift()
    steps = [[0, 0], [6, 3], [3, 8], [-5, 5], [-7, -2], [-2, -7], [5, -5]]
    if m.step = invalid then m.step = 0
    from = steps[m.step]
    m.step = (m.step + 1) mod steps.Count()
    m.top.findNode("moveBy").keyValue = [from, steps[m.step]]
    m.top.findNode("move").control = "start"
end sub
