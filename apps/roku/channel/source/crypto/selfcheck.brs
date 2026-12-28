' Known answers, looked at every time the receiver starts. The arithmetic counts on a few things that Roku's
' documents leave open (what a sum does past 32 bits, how exact "\" is on a LongInteger), and a wrong answer
' must end in a message and never in a weak key. What takes long is only in cipherStep,
' for the check in the settings.

function cipherWorks() as boolean
    return cipherStep(0).right and cipherStep(1).right
end function

' The start of ChaCha20's stream (section 2.3.2 of RFC 8439), and Poly1305 over what was encrypted (section 2.8.2).
function streamAnswer() as string
    key = CreateObject("roByteArray")
    for i = 0 to 31
        key.push(i)
    end for
    stream = chacha20Stream(key, bytesFromHex("000000090000004a00000000"), 1, 1)
    text = "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."
    key = bytesFromHex("808182838485868788898a8b8c8d8e8f909192939495969798999a9b9c9d9e9f")
    sealed = chachaPolySeal(key, bytesFromHex("070000004041424344454647"), bytesFromHex("50515253c0c1c2c3c4c5c6c7"), bytesFromText(text))
    return bytesToHex(bytesSlice(stream, 0, 16)) + bytesToHex(bytesSlice(sealed, sealed.Count() - 16, 16))
end function

function streamWanted() as string
    return "10f1e7e4d13b5915500fdd1fa32071c4" + "1ae10b594f09e26a7e902ecbd0600691"
end function

' (2^255 - 20) squared is 1, with every limb as large as it gets, and three times that number squared is 9.
function numbersAnswer() as string
    minusOne = [67108844&, 33554431&, 67108863&, 33554431&, 67108863&, 33554431&, 67108863&, 33554431&, 67108863&, 33554431&]
    one = feToBytes(feMul(minusOne, minusOne))
    nine = feToBytes(feSquare(feAdd(minusOne, feAdd(minusOne, minusOne))))
    return bytesToHex(one) + bytesToHex(nine)
end function

function numbersWanted() as string
    zeros = bytesToHex(bytesNew(31))
    return "01" + zeros + "09" + zeros
end function

' The parts of a handshake.
function cipherParts() as object
    return ["Cipher", "Large numbers", "Key exchange", "Signature", "Signature check", "Typed code, first half", "Typed code, second half"]
end function

' Does one of them: { name, ms, right, gave, wanted }. The last two show what is wrong with a Roku that calculates
' wrongly. On such a one the code can also stop in the middle, and then that is what it gave.
function cipherStep(part as integer) as object
    span = CreateObject("roTimespan")
    wanted = ""
    try
        answer = cipherAnswer(part, span)
        gave = answer[0]
        wanted = answer[1]
    catch problem
        gave = problem.message
    end try
    return { name: cipherParts()[part], ms: span.TotalMilliseconds(), right: gave = wanted, gave: gave, wanted: wanted }
end function

' What comes out, and what should. The clock is set back when there is something to prepare.
function cipherAnswer(part as integer, span as object) as object
    nothing = CreateObject("roByteArray")
    if part = 0 then return [streamAnswer(), streamWanted()]
    if part = 1 then return [numbersAnswer(), numbersWanted()]
    if part = 2
        ' Section 5.2 of RFC 7748.
        shared = x25519(bytesFromHex("a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4"), bytesFromHex("e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c"))
        return [bytesToHex(shared), "c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552"]
    end if

    ' The first test in section 7.1 of RFC 8032.
    signature = "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b"
    if part = 3
        key = ed25519Key(bytesFromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"))
        span.Mark()
        return [bytesToHex(ed25519Sign(key, nothing)), signature]
    else if part = 4
        public = bytesFromHex("d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a")
        return [ed25519Verify(public, nothing, bytesFromHex(signature)).ToStr(), "true"]
    end if

    ' "the right code, receiver's side" in spec/vectors/cpace.json.
    sid = bytesFromHex("1c4aadc0932e4166451c52cc96f1d896")
    scalar = bytesFromHex("fcf2b101e85418e11c33836b5f2326e2c58f47dd8da4271c179475e0b4f2be0b")
    share = "241a99bf24c0276eb63bde919ebec81e5a43b1e404debc65fcd4988db6001509"
    if part = 5
        ci = bytesFromHex("8471636f6e747261696c206370616365207631747a32747a7061727a7271736175777263707065767462706566746c37613564357435693663706f696c624b37")
        return [bytesToHex(cpaceShare(bytesFromHex("344d3958"), ci, sid, scalar)), share]
    end if
    other = bytesFromHex("14f8be6aac67249733b1501a16ceb1990f0a3340c24cb37d9613faa4a675b47d")
    isk = cpaceKey(scalar, cpacePeer(other), sid, other, bytesFromHex(share), nothing, nothing)
    return [bytesToHex(isk), "2b2fc7117bd0b9af28532cdda76897b3fca02f8fb73aa1ff0b154829fc06a3bf99ad97b7cdddf20e7f9d92986014ff6bd8edcfb11adb5873c1a5dcf1904012bd"]
end function
