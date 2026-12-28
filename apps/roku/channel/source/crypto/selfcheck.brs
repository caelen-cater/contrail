' Known answers, looked at every time the receiver starts. The arithmetic counts on a few things that Roku's
' documents leave open (what a sum does past 32 bits, how exact "\" is on a LongInteger), and a wrong answer
' must end in a message and never in a weak key. What takes long is only in cipherTimes.

function cipherWorks() as boolean
    ' Section 2.3.2 of RFC 8439.
    key = CreateObject("roByteArray")
    for i = 0 to 31
        key.push(i)
    end for
    stream = chacha20Stream(key, bytesFromHex("000000090000004a00000000"), 1, 1)
    if bytesToHex(bytesSlice(stream, 0, 16)) <> "10f1e7e4d13b5915500fdd1fa32071c4" then return false
    ' Section 2.8.2, the authenticator over what was encrypted.
    text = "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."
    key = bytesFromHex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f")
    sealed = chachaPolySeal(key, bytesFromHex("070000004041424344454647"), bytesFromHex("50515253c0c1c2c3c4c5c6c7"), bytesFromText(text))
    if bytesToHex(bytesSlice(sealed, sealed.Count() - 16, 16)) <> "1ae10b594f09e26a7e902ecbd0600691" then return false
    ' (2^255 - 20) squared is 1, with every limb as large as it gets.
    minusOne = [67108844&, 33554431&, 67108863&, 33554431&, 67108863&, 33554431&, 67108863&, 33554431&, 67108863&, 33554431&]
    one = feToBytes(feMul(minusOne, minusOne))
    if one[0] <> 1 or not bytesAreZero(bytesSlice(one, 1, 31)) then return false
    nine = feToBytes(feSquare(feAdd(minusOne, feAdd(minusOne, minusOne))))
    return nine[0] = 9 and bytesAreZero(bytesSlice(nine, 1, 31))
end function

' Each operation of a handshake once, with the milliseconds it takes and whether its answer is right.
function cipherTimes() as object
    list = []
    span = CreateObject("roTimespan")
    works = cipherWorks()
    list.push({ name: "Cipher", ms: span.TotalMilliseconds(), right: works })

    span.Mark()
    shared = x25519(bytesFromHex("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4"), bytesFromHex("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c"))
    list.push({ name: "Key exchange", ms: span.TotalMilliseconds(), right: bytesToHex(shared) = "c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552" })

    key = ed25519Key(bytesFromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
    span.Mark()
    signature = ed25519Sign(key, CreateObject("roByteArray"))
    list.push({ name: "Signature", ms: span.TotalMilliseconds(), right: Left(bytesToHex(signature), 32) = "e5564300c360ac729086e2cc806e828a" })
    span.Mark()
    valid = ed25519Verify(key.public, CreateObject("roByteArray"), signature)
    list.push({ name: "Signature check", ms: span.TotalMilliseconds(), right: valid })

    ' Appendix B.3 of the CPace draft: the receiver's share.
    prs = bytesFromText("Password")
    sid = bytesFromHex("7e4b4791d6a8ef019b936c79fb7f2c57")
    ci = bytesFromHex("0b415f696e69746961746f720b425f726573706f6e646572")
    scalar = bytesFromHex("d2316b454718c35362d83d69df6320f38578ed5984651435e2949762d900b80d")
    span.Mark()
    share = cpaceShare(prs, ci, sid, scalar)
    list.push({ name: "Typed code, first half", ms: span.TotalMilliseconds(), right: Left(bytesToHex(share), 32) = "3ea7e0b19560d7c0b0f5734f63b95528" })
    span.Mark()
    none = CreateObject("roByteArray")
    isk = cpaceKey(scalar, cpacePeer(share), sid, share, share, none, none)
    list.push({ name: "Typed code, second half", ms: span.TotalMilliseconds(), right: isk.Count() = 64 })
    return list
end function
