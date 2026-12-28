' The group underneath Ed25519 and ristretto255: -x^2 + y^2 = 1 + d x^2 y^2 modulo 2^255 - 19.
'
' A point is { x, y, z, t } with x and y divided by z, and t = x y / z.
' Ready to be added, a point is [y + x, y - x, 2 d t, 2 z].

function curveConstants() as object
    all = GetGlobalAA()
    if all.curveConstants = invalid
        all.curveConstants = {
            d: feFromHex("a3785913ca4deb75abd841414d0a700098e879777940c78c73fe6f2bee6c0352"),
            d2: feFromHex("59f1b226949bd6eb56b183829a14e00030d1f3eef2808e19e7fcdf56dcd90624"),
            rootMinusOne: feFromHex("b0a00e4a271beec478e42fad0618432fa7d7fb3d99004d2b0bdfc14f8024832b"),
            rootAdMinusOne: feFromHex("1b2e7b49a0f6977ebd54781b0c8e9daffdd1f531c9fc3c0fac48832bbf316937"),
            inverseRootAMinusD: feFromHex("ea405d80aafdc899be72415a17162f9d40d801fe917bc216a2fcafcf05896c78"),
            oneMinusDSquared: feFromHex("76c15f94c1097ce20f355ecd38a1812ce4df70beddab9499d7e0b3b2a8729002"),
            dMinusOneSquared: feFromHex("204ded44aa5aad3199191eb02c4a9ed2eb4e9b522fd3dc4c41226cf67ab36859")
        }
    end if
    return all.curveConstants
end function

function feFromHex(text as string) as object
    return feFromBytes(bytesFromHex(text))
end function

function pointZero() as object
    return { x: feZero(), y: feOne(), z: feOne(), t: feZero() }
end function

' The base point of Ed25519, in a table for pointSum. It is made once.
function pointBaseTable() as object
    all = GetGlobalAA()
    if all.pointBaseTable = invalid
        x = feFromHex("1ad5258f602d56c9b2a7259560c72c695cdcd6fd31e2a4c0fe536ecdd3366921")
        y = feFromHex("5866666666666666666666666666666666666666666666666666666666666666")
        all.pointBaseTable = pointTable({ x: x, y: y, z: feOne(), t: feMul(x, y) })
    end if
    return all.pointBaseTable
end function

function pointReady(p as object) as object
    return [feAdd(p.y, p.x), feSub(p.y, p.x), feMul(p.t, curveConstants().d2), feAdd(p.z, p.z)]
end function

' p + q, with q from pointReady.
function pointAdd(p as object, q as object) as object
    a = feMul(feSub(p.y, p.x), q[1])
    b = feMul(feAdd(p.y, p.x), q[0])
    c = feMul(p.t, q[2])
    d = feMul(p.z, q[3])
    e = feSub(b, a)
    f = feSub(d, c)
    g = feAdd(d, c)
    h = feAdd(b, a)
    return { x: feMul(e, f), y: feMul(g, h), z: feMul(f, g), t: feMul(e, h) }
end function

' p doubled n times, at least once. Only the last one needs its t.
function pointDouble(p as object, n = 1 as integer) as object
    x = p.x
    y = p.y
    z = p.z
    e = x
    h = y
    for i = 1 to n
        a = feSquare(x)
        b = feSquare(y)
        c = feSquare(z)
        e = feMul(x, y)
        e = feAdd(e, e)
        g = feSub(b, a)
        h = feAdd(a, b)
        f = feAdd(feAdd(c, c), feSub(a, b))
        x = feMul(e, f)
        y = feMul(g, h)
        z = feMul(f, g)
    end for
    return { x: x, y: y, z: z, t: feMul(e, h) }
end function

function pointNeg(p as object) as object
    return { x: feNeg(p.x), y: p.y, z: p.z, t: feNeg(p.t) }
end function

' 0 to 15 times p, ready to be added.
function pointTable(p as object) as object
    ready = pointReady(p)
    points = [pointZero(), p]
    for i = 2 to 15
        if (i and 1) = 0 then points.push(pointDouble(points[i \ 2])) else points.push(pointAdd(points[i - 1], ready))
    end for
    table = []
    for each point in points
        table.push(pointReady(point))
    end for
    return table
end function

' The sum of scalars[i] times the point of tables[i]. Scalars are 32 bytes, little endian, below 2^255.
' Four bits at a time, and every step does the same work whatever the scalars are.
function pointSum(scalars as object, tables as object) as object
    sum = pointZero()
    for i = 63 to 0 step -1
        if i < 63 then sum = pointDouble(sum, 4)
        for j = 0 to scalars.Count() - 1
            byte = scalars[j][i \ 2]
            if (i and 1) = 1 then byte = byte >> 4
            sum = pointAdd(sum, tables[j][byte and 15])
        end for
    end for
    return sum
end function

function pointMultiply(scalar as object, p as object) as object
    return pointSum([scalar], [pointTable(p)])
end function

function pointIsZero(p as object) as boolean
    return feIsZero(p.x) and feEqual(p.y, p.z)
end function

' The square root of u / v, never negative, and whether there is one. When there is none, root is the one of
' i u / v, which RFC 9496 needs.
function feRootOfRatio(u as object, v as object) as object
    i = curveConstants().rootMinusOne
    v3 = feMul(feSquare(v), v)
    v7 = feMul(feSquare(v3), v)
    root = feMul(feMul(u, v3), fePowRoot(feMul(u, v7)))
    check = feToBytes(feMul(v, feSquare(root)))
    minus = feNeg(feTight(u))
    right = bytesEqual(check, feToBytes(u))
    flipped = bytesEqual(check, feToBytes(minus))
    if flipped or bytesEqual(check, feToBytes(feMul(minus, i))) then root = feMul(root, i)
    if feIsNegative(root) then root = feTight(feNeg(root))
    return { exact: right or flipped, root: root }
end function

' The same element with limbs of their usual size, for where a sum has to stand on the right of feSub.
function feTight(f as object) as object
    return feSmall(f, 1&)
end function
