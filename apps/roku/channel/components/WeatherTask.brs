sub init()
    m.top.functionName = "watch"
end sub

' New numbers come every quarter of an hour. After a failure the wait doubles from a minute to half an hour, and
' what is known is shown for two hours at most.
sub watch()
    port = CreateObject("roMessagePort")
    m.top.observeFieldScoped("wish", port)
    place = invalid
    m.pause = 60
    due = CreateObject("roTimespan")
    m.waitFor = 0
    known = CreateObject("roTimespan")
    ' The first wish may have been there before anyone was listening.
    if m.top.wish <> invalid
        if m.top.wish.do = "weather" then place = m.top.wish.place
    end if
    while true
        message = wait(5000, port)
        if type(message) = "roSGNodeEvent"
            wish = message.getData()
            if wish.do = "towns"
                m.top.towns = findTowns(wish.text)
            else
                place = wish.place
                m.top.weather = invalid
                m.pause = 60
                m.waitFor = 0
            end if
        end if
        if place <> invalid and due.TotalSeconds() >= m.waitFor
            due.Mark()
            weather = weatherAt(place)
            if weather <> invalid
                m.top.weather = weather
                known.Mark()
                m.pause = 60
                ' Not every display at the same moment.
                m.waitFor = 900 + Rnd(180)
            else
                m.waitFor = m.pause
                m.pause = m.pause * 2
                if m.pause > 1800 then m.pause = 1800
                if known.TotalSeconds() > 7200 then m.top.weather = invalid
            end if
        end if
    end while
end sub

function ask(url as string) as dynamic
    port = CreateObject("roMessagePort")
    transfer = CreateObject("roUrlTransfer")
    transfer.SetMessagePort(port)
    transfer.SetCertificatesFile("common:/certs/ca-bundle.crt")
    transfer.SetUrl(url)
    if not transfer.AsyncGetToString() then return invalid
    event = wait(15000, port)
    if type(event) <> "roUrlEvent" then return invalid
    if event.GetResponseCode() <> 200 then return invalid
    return ParseJson(event.GetString())
end function

function weatherAt(place as object) as dynamic
    url = "https://api.open-meteo.com/v1/forecast?latitude=" + place.lat + "&longitude=" + place.lon
    url = url + "&current=temperature_2m,weather_code,is_day&daily=sunrise,sunset&timezone=auto&forecast_days=1"
    if readsFahrenheit(place.country) then url = url + "&temperature_unit=fahrenheit"
    answer = ask(url)
    if answer = invalid then return invalid
    if answer.current = invalid then return invalid
    now = answer.current
    if now.temperature_2m = invalid or now.weather_code = invalid then return invalid
    weather = { code: now.weather_code, day: now.is_day <> 0, temp: Int(now.temperature_2m + 0.5), sunrise: -1, sunset: -1 }
    if answer.daily <> invalid
        weather.sunrise = minuteOf(answer.daily.sunrise)
        weather.sunset = minuteOf(answer.daily.sunset)
    end if
    return weather
end function

' "2026-12-28T07:17" in a list, as a minute of the day. -1 where there is none, as in the polar night.
function minuteOf(list as dynamic) as integer
    if list = invalid then return -1
    if list.Count() = 0 then return -1
    if type(list[0]) <> "roString" and type(list[0]) <> "String" then return -1
    parts = Mid(list[0], 12).Split(":")
    if parts.Count() < 2 then return -1
    return Val(parts[0], 10) * 60 + Val(parts[1], 10)
end function

function findTowns(text as string) as object
    transfer = CreateObject("roUrlTransfer")
    answer = ask("https://geocoding-api.open-meteo.com/v1/search?count=5&language=en&format=json&name=" + transfer.Escape(text))
    towns = []
    if answer = invalid then return towns
    if answer.results = invalid then return towns
    for each result in answer.results
        ' Two decimals are a kilometre, which is as near as a forecast needs.
        town = { name: result.name, region: "", country: "", lat: twoDecimals(result.latitude), lon: twoDecimals(result.longitude) }
        if result.admin1 <> invalid then town.region = result.admin1
        if result.country_code <> invalid then town.country = result.country_code
        towns.push(town)
    end for
    return towns
end function

function twoDecimals(x as float) as string
    whole = Int(Abs(x) * 100 + 0.5)
    text = (whole \ 100).ToStr() + "." + Right("0" + (whole mod 100).ToStr(), 2)
    if x < 0 then text = "-" + text
    return text
end function

' The countries whose people would not know what 18 degrees are.
function readsFahrenheit(country as string) as boolean
    for each code in ["US", "BS", "BZ", "FM", "KY", "LR", "MH", "PW", "PR"]
        if code = country then return true
    end for
    return false
end function
