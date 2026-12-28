sub init()
    m.colours = tokenColours()
    m.page = m.top.findNode("page")
    m.where = "all"
    m.at = 0
    m.left = 0
    m.first = 0
    m.top.visible = false
end sub

sub onOpen()
    m.top.visible = m.top.open
    m.typed = {}
    if not m.top.open
        putAway()
    else
        m.where = "all"
        m.at = 0
        draw()
        m.top.setFocus(true)
    end if
end sub

sub go(where as string)
    ' Back on the first page, one is where one was.
    if m.where = "all" and where <> "all" then m.left = m.at
    m.where = where
    m.at = 0
    if where = "all" then m.at = m.left
    draw()
end sub

' ------------------------------------------------------------------ what is on each page

' Lines of { title, value, help, do }.
function lines() as object
    values = m.top.values
    who = {
        onscreen: ["Ask here first", "New devices wait until someone here says yes."],
        open: ["Anyone with the code", "Good for guests. They are forgotten afterwards."],
        allowlist: ["Only devices from before", "Nobody new gets in."]
    }
    if m.where = "who"
        list = []
        for each key in ["onscreen", "open", "allowlist"]
            chosen = ""
            if values.approval = key then chosen = "Now"
            list.push({ title: who[key][0], value: chosen, help: who[key][1], do: "approval", with: key })
        end for
        return list
    else if m.where = "devices"
        list = []
        for each device in m.top.devices
            help = "It gets in without anyone being asked. Press OK to forget it."
            value = ""
            if m.sure = device.id
                value = "Forget it?"
                help = "Press OK again to forget it. It then needs the code, like anyone new."
            end if
            list.push({ title: device.name, value: value, help: help, do: "forget", with: device.id })
        end for
        return list
    else if m.where = "towns"
        list = []
        for each town in m.top.towns
            value = town.country
            if town.region <> "" and town.region <> town.name then value = town.region + ", " + town.country
            list.push({ title: town.name, value: value, help: "The weather comes from Open-Meteo, which is told where this town is, to the kilometre.", do: "place", with: town })
        end for
        return list
    else if m.where = "check"
        list = []
        for each time in m.top.times
            value = time.ms.ToStr() + " ms"
            help = "Someone new needs three key exchanges and a signature check. A typed code needs both of its halves as well."
            if not time.right
                value = "Wrong"
                help = "This Roku worked something out wrongly. Please tell the makers of Contrail which model it is."
            end if
            list.push({ title: time.name, value: value, help: help, do: "" })
        end for
        return list
    end if

    place = "Off"
    if values.place <> invalid then place = values.place.name
    count = "None"
    if m.top.devices <> invalid
        if m.top.devices.Count() > 0 then count = m.top.devices.Count().ToStr()
    end if
    list = [
        { title: "Name", value: values.name, help: "What people see when they share to this display.", do: "ask", with: "name" },
        { title: "Who can cast", value: who[values.approval][0], help: who[values.approval][1], do: "go", with: "who" },
        { title: "Weather", value: place, help: "Shown next to the time, for a town that you name. Weather data by Open-Meteo.com.", do: "ask", with: "place" },
        { title: "Remembered devices", value: count, help: "They get in without anyone being asked.", do: "go", with: "devices" },
        { title: "New code", value: "", help: "The code and the QR code change now, and the old ones stop working.", do: "rotate", with: "" },
        { title: "Address", value: values.relay, help: "Where people go to type the code. Change it if you run your own.", do: "ask", with: "relay" },
        { title: "Check this Roku", value: "", help: "Tries the encryption and shows how long it takes. That needs a few seconds.", do: "check", with: "" }
    ]
    if values.relay = "none" then list[5].value = "Only this network"
    return list
end function

sub draw()
    if not m.top.open or m.top.values = invalid then return
    m.page.removeChildrenIndex(m.page.getChildCount(), 0)
    ink = m.colours.light
    x = 398
    width = 1124
    uiPicture(m.page, "pkg:/images/shadow.9.png", x - 60, 66, width + 120, 928 + 60, m.colours.paneShadow)
    uiPicture(m.page, "pkg:/images/pane.9.png", x, 108, width, 864, m.colours.pane)
    titles = { all: "Settings", who: "Who can cast", devices: "Remembered devices", towns: "Which one?", check: "Check this Roku" }
    uiText(m.page, titles[m.where], "name", 46, ink, x + 60, 212)

    list = lines()
    if m.at >= list.Count() then m.at = list.Count() - 1
    if m.at < 0 then m.at = 0
    ' Seven lines at a time.
    if m.at < m.first then m.first = m.at
    if m.at > m.first + 6 then m.first = m.at - 6
    if m.first > m.at then m.first = 0
    y = 258
    if list.Count() = 0
        words = "Nobody is remembered yet."
        if m.where = "check" then words = "One moment."
        if m.where = "towns" then words = "No town of that name was found."
        uiText(m.page, words, "text", 34, uiAlpha(ink, 0.72), x + 60, y + 54)
        return
    end if
    last = m.first + 6
    if last > list.Count() - 1 then last = list.Count() - 1
    for i = m.first to last
        line = list[i]
        if i = m.at then uiPicture(m.page, "pkg:/images/pill.9.png", x + 28, y - 1, width - 56, 86, "0xffffff24")
        value = uiText(m.page, "", "label", 34, uiAlpha(ink, 0.64), 0, 0)
        uiName(value, line.value, "label", 34)
        if uiWidth(value) > 560 then value.width = 560
        uiPlace(value, x + width - 60 - uiWidth(value), y + 54)
        title = uiText(m.page, "", "label", 34, ink, 0, 0)
        uiName(title, line.title, "label", 34)
        room = value.translation[0] - 40 - (x + 60)
        if uiWidth(title) > room then title.width = room
        uiPlace(title, x + 60, y + 54)
        y = y + 84
    end for

    rule = uiNode(m.page, "Rectangle")
    rule.color = uiAlpha(ink, 0.12)
    rule.width = width - 120
    rule.height = 1
    rule.translation = [x + 60, 862]
    help = uiText(m.page, list[m.at].help, "text", 28, uiAlpha(ink, 0.72), x + 60, 902)
    help.width = width - 120
    help.wrap = true
    help.maxLines = 2
    help.lineSpacing = 2
end sub

' ------------------------------------------------------------------ the remote

function onKeyEvent(key as string, press as boolean) as boolean
    if not press then return true
    if key = "back" or key = "left"
        m.sure = invalid
        if m.where = "all" then m.top.open = false else go("all")
    else if key = "up" or key = "down"
        m.sure = invalid
        list = lines()
        if key = "up" then m.at = m.at - 1 else m.at = m.at + 1
        if m.at < 0 then m.at = list.Count() - 1
        if m.at >= list.Count() then m.at = 0
        draw()
    else if key = "OK" or key = "right"
        list = lines()
        if m.at < list.Count() then choose(list[m.at])
    end if
    return true
end function

sub choose(line as object)
    if line.do = "go"
        go(line.with)
    else if line.do = "ask"
        ask(line.with)
    else if line.do = "forget"
        if m.sure = line.with
            m.sure = invalid
            m.top.wish = { do: "forget", value: line.with }
        else
            m.sure = line.with
            draw()
        end if
    else if line.do = "check"
        m.top.times = []
        go("check")
        m.top.wish = { do: "check", value: "" }
    else if line.do = "rotate"
        m.top.wish = { do: "rotate", value: "" }
        m.top.open = false
    else if line.do = "approval" or line.do = "place"
        m.top.wish = { do: line.do, value: line.with }
        go("all")
    end if
end sub

' ------------------------------------------------------------------ typing

sub ask(what as string)
    titles = { name: "What should this display be called?", place: "Which town?", relay: "Where do people type the code?" }
    messages = {
        name: ["Kitchen TV, for example."],
        place: ["Leave it empty for no weather."],
        relay: ["contrail.sh, or the address of your own, such as 192.168.1.5:8443. Leave it empty to be found only on this network, with the Contrail app."]
    }
    dialog = CreateObject("roSGNode", "StandardKeyboardDialog")
    dialog.title = titles[what]
    dialog.message = messages[what]
    dialog.buttons = ["OK", "Cancel"]
    values = m.top.values
    if m.typed[what] <> invalid
        dialog.text = m.typed[what]
    else if what = "name"
        dialog.text = values.name
    else if what = "place" and values.place <> invalid
        dialog.text = values.place.name
    else if what = "relay" and values.relay <> "none"
        dialog.text = values.relay
    end if
    if dialog.textEditBox <> invalid then dialog.textEditBox.cursorPosition = Len(dialog.text)
    dialog.observeField("buttonSelected", "onTyped")
    dialog.observeField("wasClosed", "onClosed")
    m.asked = what
    m.dialog = dialog
    m.top.typing = true
    m.top.getScene().dialog = dialog
end sub

' Takes the keyboard off the screen when something else needs it. What was typed is there again when the same line
' is chosen the next time.
sub putAway()
    if m.dialog = invalid then return
    m.typed[m.asked] = m.dialog.text
    m.dialog.close = true
end sub

sub onTyped()
    text = m.dialog.text.Trim()
    if m.dialog.buttonSelected = 0
        if m.asked = "relay" and text <> "" and addressParse(text) = invalid
            m.dialog.message = ["That is not an address. It looks like contrail.sh, or 192.168.1.5:8443."]
            return
        end if
        if m.asked = "name" and text = ""
            m.dialog.message = ["It needs a name."]
            return
        end if
        if m.asked = "name" then m.top.wish = { do: "name", value: textClean(text, 64) }
        if m.asked = "relay"
            if text = "" then text = "none"
            m.top.wish = { do: "relay", value: text }
        end if
        if m.asked = "place"
            if text = "" then m.top.wish = { do: "place", value: invalid } else m.top.wish = { do: "towns", value: text }
        end if
    end if
    m.typed.Delete(m.asked)
    m.dialog.close = true
end sub

' Whoever listens to this decides what gets the keys now.
sub onClosed()
    m.dialog = invalid
    m.top.typing = false
end sub

sub onTowns()
    if m.top.open then go("towns")
end sub

sub onTimes()
    if m.top.open and m.where = "check" then draw()
end sub
