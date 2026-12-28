' What the channel keeps in the registry of the Roku. It survives updates and restarts, and goes when the
' channel is removed.
'
' Section "settings": name, relay ("none" for no relay), approval, place (lines: name, country, lat, lon).
' Section "receiver": seed and static (the private keys, in hexadecimal), entropy, state (rxKept).

function settingsRead() as object
    section = CreateObject("roRegistrySection", "settings")
    settings = { name: "", relay: "contrail.sh", approval: "onscreen", place: "" }
    for each key in settings.Keys()
        if section.Exists(key) then settings[key] = section.Read(key)
    end for
    if settings.name = "" then settings.name = deviceName()
    settings.place = placeFrom(settings.place)
    return settings
end function

' A place is { name, country, lat, lon }, all of them texts. Lines will do for that. ParseJson is for tasks only, says
' Roku, and the settings are read by the screen.
function placeText(place as dynamic) as string
    if place = invalid then return ""
    return [place.name, place.country, place.lat, place.lon].Join(Chr(10))
end function

function placeFrom(text as string) as dynamic
    parts = text.Split(Chr(10))
    if parts.Count() <> 4 then return invalid
    return { name: parts[0], country: parts[1], lat: parts[2], lon: parts[3] }
end function

sub settingsWrite(key as string, value as string)
    section = CreateObject("roRegistrySection", "settings")
    section.Write(key, value)
    section.Flush()
end sub

' What its owner calls this Roku, or what it is.
function deviceName() as string
    info = CreateObject("roDeviceInfo")
    name = info.GetFriendlyName()
    if name = "" then name = "Roku"
    return name
end function
