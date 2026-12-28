sub Main(args as object)
    screen = CreateObject("roSGScreen")
    port = CreateObject("roMessagePort")
    screen.SetMessagePort(port)
    ' Voice remotes and other devices on the network talk to a channel through this. There is nothing in this one
    ' to link to, and an event that nobody takes would stay in the queue.
    input = CreateObject("roInput")
    input.SetMessagePort(port)

    scene = screen.CreateScene("MainScene")
    screen.Show()
    if args <> invalid
        if args.check <> invalid then scene.check = true
    end if
    while true
        event = wait(0, port)
        if type(event) = "roSGScreenEvent"
            if event.isScreenClosed() then return
        else if type(event) = "roInputEvent"
            if event.isInput()
                info = event.getInfo()
                if info.id <> invalid and info.type = "transport" then input.EventResponse({ id: info.id, status: "unhandled" })
            end if
        end if
    end while
end sub
