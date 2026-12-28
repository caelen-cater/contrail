' Codes and the keys that come from them (section 8).

function codeAlphabet() as string
    return "23456789ACDEFGHJKMNPQRTVWXY"
end function

function isPublicHalf(text as string) as boolean
    return Len(text) >= 2 and Len(text) <= 12 and textIsMadeOf(text, codeAlphabet())
end function

' kind is "qr" for the secret in the link and "code" for the key of CPace.
function pskFrom(kind as string, ikm as object) as dynamic
    if kind <> "qr" and kind <> "code" then return invalid
    return hkdfSha256(ikm, bytesFromText("contrail psk v1"), bytesFromText(kind), 32)
end function

function cpaceChannel(sender as string, receiver as string, publicHalf as string) as object
    return cborLabelled("contrail cpace v1", [sender, receiver, publicHalf])
end function

' size characters, each picked at random.
function textRandom(size as integer, letters as string) as string
    out = ""
    for i = 1 to size
        out = out + Mid(letters, randomBelow(Len(letters)) + 1, 1)
    end for
    return out
end function
