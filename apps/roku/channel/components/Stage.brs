sub init()
    m.video = m.top.findNode("video")
    m.picture = m.top.findNode("picture")
    m.cover = m.top.findNode("cover")
    m.title = m.top.findNode("title")
    m.load = invalid
    m.hold = false
    m.played = false
    m.wanted = ""
    m.told = ""
    m.toldAt = CreateObject("roTimespan")

    m.video.setCertificatesFile("common:/certs/ca-bundle.crt")
    ' The bar that Roku shows over a video, in the colour of the product.
    signal = tokenColours().signal
    m.video.trickPlayBar.filledBarBlendColor = signal
    m.video.bufferingBar.filledBarBlendColor = signal
    m.video.retrievingBar.filledBarBlendColor = signal
    m.video.observeField("state", "onState")
    m.video.observeField("position", "onPosition")
    m.video.observeField("bufferingStatus", "onBuffering")
    m.video.observeField("downloadedSegment", "onBuffering")

    agent = CreateObject("roHttpAgent")
    agent.SetCertificatesFile("common:/certs/ca-bundle.crt")
    m.picture.setHttpAgent(agent)
    m.cover.setHttpAgent(agent)
    m.picture.observeField("loadStatus", "onPicture")
    m.cover.observeField("loadStatus", "onCover")
end sub

' An order of receiver/stage.brs: load, play, pause, seek, halt or close.
sub obey(order as object)
    if order.order = "load"
        load(order)
    else if order.order = "play"
        want("playing")
    else if order.order = "pause"
        want("paused")
    else if order.order = "seek"
        ' A pause stays a pause. Whether a paused player says where it is now is not documented, so this does.
        paused = m.video.state = "paused"
        if m.wanted <> "" then paused = m.wanted = "paused"
        m.video.autoplayAfterSeek = not paused
        m.video.seek = order.position / 1000
        if paused then m.top.report = { load: m.load, state: "paused", position: order.position }
    else if order.order = "halt" or order.order = "close"
        halt()
    end if
end sub

' Pause and play for a video that has begun, never "play", which starts it from the beginning. Two people can press
' both within a moment, and what a Roku does with the second one while it is busy with the first is not documented:
' the second waits until the first has been done.
sub want(state as string)
    m.wanted = state
    if m.told <> "" and m.toldAt.TotalMilliseconds() < 3000 then return
    m.told = ""
    if m.video.state = state
        m.wanted = ""
        return
    end if
    m.told = state
    m.toldAt.Mark()
    if state = "paused" then m.video.control = "pause" else m.video.control = "resume"
end sub

' The player has done something, perhaps what it was told.
sub settle()
    if m.wanted = "" then return
    m.told = ""
    want(m.wanted)
end sub

sub halt()
    m.load = invalid
    m.wanted = ""
    m.told = ""
    m.top.ready = false
    m.top.takesKeys = false
    m.video.control = "stop"
    m.video.content = invalid
    m.video.visible = false
    m.picture.uri = ""
    m.picture.visible = false
    m.cover.uri = ""
    m.cover.visible = false
    m.title.visible = false
end sub

sub load(order as object)
    halt()
    m.load = order.load
    m.played = false
    m.hold = order.paused
    if order.image
        m.picture.uri = order.url
        m.picture.visible = true
        return
    end if
    content = CreateObject("roSGNode", "ContentNode")
    content.url = order.url
    format = streamFormat(order)
    if format <> "" then content.streamFormat = format
    if order.title <> invalid then content.title = order.title
    if order.startAt > 0 then content.playStart = order.startAt \ 1000
    m.video.content = content
    m.video.visible = true
    m.top.takesKeys = true
    m.video.autoplayAfterSeek = true
    m.video.control = "play"

    ' A sound has nothing to look at, so its title and its picture are shown.
    if isSound(order, format)
        if order.poster <> invalid
            m.cover.uri = order.poster
            m.cover.visible = true
        end if
        if order.title <> invalid
            uiName(m.title, order.title, "name", 54)
            m.title.color = tokenColours().light
            m.title.visible = true
        end if
    end if
end sub

' Roku wants to be told what a stream is. What the sender said comes first, then the end of the address.
function streamFormat(order as object) as string
    mime = ""
    if order.mime <> invalid then mime = LCase(order.mime.Split(";")[0].Trim())
    types = {
        "video/mp4": "mp4", "video/quicktime": "mp4", "video/x-m4v": "mp4", "video/x-matroska": "mkv",
        "application/vnd.apple.mpegurl": "hls", "application/x-mpegurl": "hls", "audio/mpegurl": "hls",
        "application/dash+xml": "dash",
        "audio/mpeg": "mp3", "audio/mp4": "mp4", "audio/aac": "es.aac-adts", "audio/flac": "flac", "audio/x-flac": "flac"
    }
    if types.DoesExist(mime) then return types[mime]
    path = LCase(order.url.Split("?")[0].Split("#")[0])
    endings = { m3u8: "hls", mpd: "dash", mp4: "mp4", m4v: "mp4", mov: "mp4", m4a: "mp4", mkv: "mkv", mp3: "mp3", flac: "flac", aac: "es.aac-adts" }
    for each ending in endings
        if Right(path, Len(ending) + 1) = "." + ending then return endings[ending]
    end for
    return ""
end function

function isSound(order as object, format as string) as boolean
    if order.mime <> invalid then return LCase(Left(order.mime, 6)) = "audio/"
    return format = "mp3" or format = "flac" or format = "es.aac-adts" or LCase(Right(order.url.Split("?")[0], 4)) = ".m4a"
end function

' ------------------------------------------------------------------ what happens

sub onState()
    if m.load = invalid then return
    state = m.video.state
    if state = "buffering"
        if m.played then report("buffering") else report("loading")
    else if state = "playing"
        if m.hold
            ' It was to be loaded and not played: its first picture is there, and that is where it stops.
            m.hold = false
            want("paused")
            return
        end if
        m.played = true
        m.top.ready = true
        report("playing")
        settle()
    else if state = "paused"
        m.played = true
        m.top.ready = true
        report("paused")
        settle()
    else if state = "finished"
        report("ended")
    else if state = "error"
        failed(errorOf(m.video.errorCode), m.video.errorMsg)
    end if
end sub

sub onPosition()
    if m.load <> invalid and m.video.state = "playing" and m.played then report("playing")
end sub

sub onBuffering()
    if m.load <> invalid then m.top.data = true
end sub

sub onPicture()
    if m.load = invalid or m.picture.uri = "" then return
    if m.picture.loadStatus = "ready"
        fit(m.picture, 0, 0, 1920, 1080)
        m.top.ready = true
        m.top.report = { load: m.load, state: "playing" }
    else if m.picture.loadStatus = "failed"
        failed("load_failed", "the picture could not be loaded")
    end if
end sub

sub onCover()
    if m.cover.loadStatus = "ready" then fit(m.cover, 680, 190, 560, 560)
end sub

' As large as it can be in a frame, in the middle of it, and in its own shape. scaleToFit is made for this, but what
' it does together with a size to load is not documented, and a stretched picture would be the price of a wrong guess.
sub fit(poster as object, x as float, y as float, width as float, height as float)
    wide = poster.bitmapWidth
    high = poster.bitmapHeight
    if wide <= 0 or high <= 0
        wide = width
        high = height
    end if
    scale = width / wide
    if height / high < scale then scale = height / high
    poster.width = wide * scale
    poster.height = high * scale
    poster.translation = [x + (width - wide * scale) / 2, y + (height - high * scale) / 2]
end sub

sub report(state as string)
    news = { load: m.load, state: state }
    if m.played
        duration = m.video.duration
        ' A live stream has no length.
        news.live = duration <= 0
        if duration > 0 then news.duration = Int(duration * 1000)
        news.position = 0
        if m.video.position <> invalid then news.position = Int(m.video.position * 1000)
    end if
    m.top.report = news
end sub

sub failed(code as string, message as string)
    m.top.report = { load: m.load, state: "error", error: { code: code, message: message } }
end sub

' The codes are listed with the Video node. Everything that is not about the media itself is about getting it.
function errorOf(code as integer) as string
    if code = -5 then return "format"
    if code = -6 then return "drm"
    return "load_failed"
end function
