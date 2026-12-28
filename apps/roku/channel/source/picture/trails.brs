' The QR code as the product draws it (apps/receiver-linux/ui/lib/qr.js): every run of dark modules along a
' row is a short trail with rounded ends. The middle of every module keeps its colour, which is what a reader
' looks at.
'
' Two things differ from there, because of what readers made of small, turned and blurred pictures. The three
' finders are squares with only their corner dots taken off: OpenCV finds none of the rounder ones. And the line
' between two rows is a lighter shade and not white, where ZXing missed one code in eight at two pixels a module.
' Like this, both read it as often as plain squares.

' Rows of levels for pngFromLevels, with dots to a module and no margin.
function trailsFromQr(qr as object, dots as integer) as object
    size = qr.size
    rows = []
    for y = 0 to size - 1
        for line = 0 to dots - 1
            row = bytesNew(size * dots)
            shade = 3
            if line = dots - 1 then shade = 2
            x = 0
            while x < size
                if trailsInFinder(size, x, y)
                    if qr.rows[y][x] = 1 then trailsFill(row, x * dots, (x + 1) * dots - 1, 3)
                else if trailsIsDark(qr, x, y)
                    first = x
                    while trailsIsDark(qr, x + 1, y)
                        x = x + 1
                    end while
                    from = first * dots
                    till = (x + 1) * dots - 1
                    trailsFill(row, from, till, shade)
                    ' Under five dots a module has none to lose.
                    if dots >= 5 and (line = 0 or line = dots - 1)
                        row[from] = 0
                        row[till] = 0
                    else if dots >= 5 and (line = 1 or line = dots - 2)
                        row[from] = 2
                        row[till] = 2
                    end if
                end if
                x = x + 1
            end while
            rows.push(row)
        end for
    end for
    if dots < 5 then return rows
    last = 7 * dots - 1
    for each corner in [[0, 0], [size * dots - last - 1, 0], [0, size * dots - last - 1]]
        for each inset in [0, 2 * dots]
            for each y in [inset, last - inset]
                rows[corner[1] + y][corner[0] + inset] = 0
                rows[corner[1] + y][corner[0] + last - inset] = 0
            end for
        end for
    end for
    return rows
end function

sub trailsFill(row as object, from as integer, till as integer, level as integer)
    for i = from to till
        row[i] = level
    end for
end sub

function trailsInFinder(size as integer, x as integer, y as integer) as boolean
    return (y < 7 and (x < 7 or x >= size - 7)) or (y >= size - 7 and x < 7)
end function

function trailsIsDark(qr as object, x as integer, y as integer) as boolean
    if x >= qr.size then return false
    return qr.rows[y][x] = 1 and not trailsInFinder(qr.size, x, y)
end function
