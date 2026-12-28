' Roku has no call for random bytes. The strongest source that it documents is GetRandomUUID: 122 random bits
' from the operating system. So there is a pool, a SHA-512 chain, that takes three of those for every 32 bytes,
' and everything else that a stranger could not know: a seed kept from the last run, and when things happened.
' It is as good as its best source.

sub randomStir(b as object)
    all = GetGlobalAA()
    mix = CreateObject("roByteArray")
    if all.randomPool <> invalid then mix.append(all.randomPool)
    mix.append(b)
    all.randomPool = sha512(mix)
end sub

sub randomStirText(text as string)
    randomStir(bytesFromText(text))
end sub

function randomBytes(size as integer) as object
    out = CreateObject("roByteArray")
    info = CreateObject("roDeviceInfo")
    while out.Count() < size
        randomStirText(info.GetRandomUUID() + info.GetRandomUUID() + info.GetRandomUUID())
        seed = bytesFromText("contrail random v1 ")
        seed.append(GetGlobalAA().randomPool)
        block = sha512(seed)
        ' The pool moves on, so what is in memory later does not tell what came out before.
        randomStirText("next")
        for i = 0 to 31
            if out.Count() < size then out.push(block[i])
        end for
    end while
    return out
end function

' A whole number from 0 to below - 1, each as likely as the others.
function randomBelow(below as integer) as integer
    limit = 65536 - (65536 mod below)
    while true
        b = randomBytes(2)
        x = b[0] * 256 + b[1]
        if x < limit then return x mod below
    end while
    return 0
end function
