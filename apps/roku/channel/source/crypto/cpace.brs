' CPACE-RISTR255-SHA512 of draft-irtf-cfrg-cpace-21, initiator-responder setting.

sub cpacePut(out as object, b as object)
    size = b.Count()
    while size >= 128
        out.push((size and 127) or 128)
        size = size >> 7
    end while
    out.push(size)
    out.append(b)
end sub

function cpaceLength(size as integer) as integer
    if size >= 128 then return size + 2
    return size + 1
end function

function cpaceGenerator(prs as object, ci as object, sid as object) as object
    dsi = bytesFromText("CPaceRistretto255")
    padding = 127 - cpaceLength(prs.Count()) - cpaceLength(dsi.Count())
    if padding < 0 then padding = 0
    text = CreateObject("roByteArray")
    for each part in [dsi, prs, bytesNew(padding), ci, sid]
        cpacePut(text, part)
    end for
    return ristrettoFromHash(sha512(text))
end function

' This side's share, for a scalar below the order.
function cpaceShare(prs as object, ci as object, sid as object, scalar as object) as object
    return ristrettoEncode(pointMultiply(scalar, cpaceGenerator(prs, ci, sid)))
end function

' The other side's share as a point. invalid when CPace says to give up: it does not decode, or is the identity.
' The group has prime order and scalars are not zero, so the shared point is the identity only if the share is.
function cpacePeer(share as object) as dynamic
    if share.Count() <> 32 or bytesAreZero(share) then return invalid
    return ristrettoDecode(share)
end function

' The intermediate session key, 64 bytes. a is the initiator.
function cpaceKey(scalar as object, peer as object, sid as object, shareA as object, shareB as object, ada as object, adb as object) as object
    text = CreateObject("roByteArray")
    for each part in [bytesFromText("CPaceRistretto255_ISK"), sid, ristrettoEncode(pointMultiply(scalar, peer)), shareA, ada, shareB, adb]
        cpacePut(text, part)
    end for
    return sha512(text)
end function
