' What the channel keeps in the registry of the Roku. It survives updates and restarts, and goes when the
' channel is removed.
'
' Section "settings": name, relay ("none" for no relay), approval, place (JSON), unit, awake.
' Section "receiver": seed and static (the private keys, in hexadecimal), entropy, state (rxKept).

function settingsRead() as object
    section = CreateObject("roRegistrySection", "settings")
    settings = { name: "", relay: "contrail.sh", approval: "onscreen", place: "", unit: "", awake: "off" }
    for each key in settings.Keys()
        if section.Exists(key) then settings[key] = section.Read(key)
    end for
    if settings.name = "" then settings.name = deviceName()
    return settings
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
