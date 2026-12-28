' Helpers for the screens. All sizes are pixels of a display of 1920 by 1080, which is what the channel tells the
' Roku that it is drawn for. They are the sizes of the receiver for Linux at 1080p: its stylesheets have the
' reasons (apps/receiver-linux/ui/screens/sky/face/face.css and ui/lib/shared.css).

function uiNode(parent as object, kind as string) as object
    node = CreateObject("roSGNode", kind)
    parent.appendChild(node)
    return node
end function

' A text in one of the channel's own fonts, standing on a baseline.
function uiText(parent as object, text as string, font as string, size as integer, colour as string, x as float, baseline as float) as object
    label = uiNode(parent, "Label")
    label.font = uiFont(font, size)
    label.color = colour
    label.text = text
    uiPlace(label, x, baseline)
    return label
end function

function uiFont(name as string, size as integer) as object
    font = CreateObject("roSGNode", "Font")
    font.uri = "pkg:/fonts/" + name + ".ttf"
    font.size = size
    return font
end function

' A Label is placed by its top. In every cut of the channel's font the baseline is 1.09 times the size below that.
' The Roku does not tell where the baseline of its own font is. In most fonts it is a third of the size below the
' middle of the line.
sub uiPlace(label as object, x as float, baseline as float)
    size = label.font.size
    if Left(label.font.uri, 4) = "pkg:"
        above = 1.09 * size
    else
        above = 0.35 * size + label.boundingRect().height / 2
    end if
    label.translation = [x, baseline - above]
end sub

function uiWidth(label as object) as float
    return label.boundingRect().width
end function

function uiPicture(parent as object, uri as string, x as float, y as float, width as float, height as float, colour = "0xffffffff" as string) as object
    poster = uiNode(parent, "Poster")
    poster.loadSync = true
    poster.uri = uri
    poster.width = width
    poster.height = height
    poster.blendColor = colour
    poster.translation = [x, y]
    return poster
end function

' Names that people have given may hold letters that the channel's fonts lack. Then the whole name is set in the
' font of the Roku, which has more of them.
sub uiName(label as object, text as string, font as string, size as integer)
    fits = true
    for each point in pointsFromUtf8(bytesFromText(text))
        if point >= 592 and (point < 7680 or point >= 7936) and (point < 8208 or point >= 8256) and point <> 8364 and point <> 8482 then fits = false
    end for
    if fits
        label.font = uiFont(font, size)
    else
        label.font = "font:MediumBoldSystemFont"
        label.font.size = size
    end if
    label.text = text
end sub

' A colour from look.brs with another opacity, from 0 to 1.
function uiAlpha(colour as string, opacity as float) as string
    return Left(colour, 8) + Right("0" + StrI(Int(opacity * 255 + 0.5), 16), 2)
end function
